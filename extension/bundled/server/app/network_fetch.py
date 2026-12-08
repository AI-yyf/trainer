"""Controlled outbound HTTP fetching for Trainer-owned source acquisition.

The sidecar must not delegate URL fetching to an unvetted transport.  This
module validates public HTTP(S) targets before DNS or proxy routing, supports
OS/environment HTTP(S) proxies and Clash/Mihomo/Surge Fake-IP TUN environments
safely without relaxing SSRF boundaries, pins direct connections to vetted IPs,
and loads the ``certifi`` CA bundle for frozen sidecar builds.
"""

from __future__ import annotations

import base64
import gzip
import http.client
import ipaddress
import os
import socket
import ssl
import time
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import unquote, urljoin, urlsplit, urlunsplit

DEFAULT_TIMEOUT_SECONDS = 12.0
DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024
DEFAULT_MAX_REDIRECTS = 4
DEFAULT_MAX_RESOLVED_ADDRESSES = 8
_REDIRECT_STATUSES = {301, 302, 303, 307, 308}
_CROSS_ORIGIN_STRIPPED_HEADERS = frozenset({"authorization", "proxy-authorization", "cookie"})
_FAKE_IP_NETWORK = ipaddress.ip_network("198.18.0.0/15")
_BLOCKED_HOST_SUFFIXES = (".localhost", ".local", ".internal")
_TRUTHY_ENV_VALUES = frozenset({"1", "true", "yes", "on"})
_MAX_CONNECT_HEADER_BYTES = 16 * 1024


class ControlledFetchError(RuntimeError):
    """A stable, display-safe failure from the controlled fetch boundary."""

    def __init__(
        self,
        code: str,
        detail: str,
        *,
        status_code: int | None = None,
    ) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code = status_code


@dataclass(frozen=True, slots=True)
class ControlledFetchResponse:
    """A fully buffered successful HTTP response."""

    body: bytes
    final_url: str
    status: int
    headers: dict[str, str]
    fetched_at: str

    @property
    def content_type(self) -> str:
        return self.headers.get("content-type", "")


@dataclass(frozen=True, slots=True)
class _ResolvedAddress:
    family: int
    protocol: int
    sockaddr: tuple[object, ...]


@dataclass(frozen=True, slots=True)
class _ResolvedTarget:
    url: str
    scheme: str
    host: str
    port: int
    request_target: str
    addresses: tuple[_ResolvedAddress, ...]


@dataclass(frozen=True, slots=True)
class _ProxyEndpoint:
    scheme: str
    host: str
    port: int
    auth_header: str | None = None


def _env_truthy(name: str) -> bool:
    return str(os.getenv(name, "") or "").strip().lower() in _TRUTHY_ENV_VALUES


def _system_proxy_disabled() -> bool:
    return _env_truthy("TRAINER_DISABLE_SYSTEM_PROXY")


def _certifi_cafile() -> str | None:
    try:
        import certifi

        cafile = str(certifi.where() or "").strip()
        if cafile and os.path.isfile(cafile):
            return cafile
    except Exception:
        return None
    return None


def _create_tls_context() -> ssl.SSLContext:
    cafile = _certifi_cafile()
    if cafile:
        return ssl.create_default_context(cafile=cafile)
    return ssl.create_default_context()


def _parse_literal_ip(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    cleaned = host.strip()
    if not cleaned:
        return None
    try:
        return ipaddress.ip_address(cleaned)
    except ValueError:
        pass
    # Catch non-canonical IPv4 literals accepted by OS resolvers (e.g. 127.1, 0x7f000001, 2130706433).
    if all(ch in "0123456789abcdefABCDEFxX." for ch in cleaned):
        try:
            packed = socket.inet_aton(cleaned)
            return ipaddress.IPv4Address(packed)
        except OSError:
            return None
    return None


def _is_fake_ip_address(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    mapped = address.ipv4_mapped if isinstance(address, ipaddress.IPv6Address) else None
    if mapped is not None:
        return mapped in _FAKE_IP_NETWORK
    return isinstance(address, ipaddress.IPv4Address) and address in _FAKE_IP_NETWORK


def _is_non_public_address(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(address, ipaddress.IPv6Address):
        # A literal that carries an IPv4 address reaches the same private space
        # through the IPv6 stack, so it is judged as that address. `ipv4_mapped`
        # covers ::ffff:0:0/96; `sixtofour` covers 2002::/16, which nothing else
        # here flags — 2002:a9fe:a9fe:: is 169.254.169.254 over 6to4 and is
        # otherwise reported as a global address.
        for embedded in (address.ipv4_mapped, address.sixtofour):
            if embedded is not None:
                return _is_non_public_address(embedded)
    return bool(
        address.is_loopback
        or address.is_private
        or address.is_link_local
        or address.is_reserved
        or address.is_multicast
        or address.is_unspecified
        or _is_fake_ip_address(address)
        or not address.is_global
    )


def _is_blocked_literal_host(host: str) -> bool:
    lowered = host.strip().rstrip(".").lower()
    if not lowered:
        return True
    if lowered == "localhost" or lowered.endswith(_BLOCKED_HOST_SUFFIXES):
        return True
    if "%" in lowered:
        return True
    literal_ip = _parse_literal_ip(lowered)
    if literal_ip is not None:
        return _is_non_public_address(literal_ip)
    return False


def _parse_public_http_url(url: str) -> tuple[str, str, str, int, str]:
    try:
        parsed = urlsplit(str(url or "").strip())
    except ValueError as exc:
        raise ControlledFetchError("invalid_url", "URL is invalid.") from exc
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"}:
        raise ControlledFetchError("unsupported_scheme", "Only http and https URLs are allowed.")
    if parsed.username is not None or parsed.password is not None:
        raise ControlledFetchError("userinfo_not_allowed", "URL userinfo is not allowed.")

    raw_host = (parsed.hostname or "").strip().rstrip(".")
    if not raw_host:
        raise ControlledFetchError("missing_host", "URL host is missing.")
    if "%" in raw_host:
        raise ControlledFetchError("blocked_address", "URL host is a non-public address.")
    if ":" in raw_host:
        host = raw_host.lower()
    else:
        try:
            host = raw_host.encode("idna").decode("ascii").lower()
        except UnicodeError as exc:
            raise ControlledFetchError("invalid_host", "URL host is invalid.") from exc

    default_port = 443 if scheme == "https" else 80
    try:
        port = parsed.port or default_port
    except ValueError as exc:
        raise ControlledFetchError("invalid_port", "URL port is invalid.") from exc
    if not 1 <= port <= 65535:
        raise ControlledFetchError("invalid_port", "URL port is invalid.")
    if port != default_port:
        raise ControlledFetchError(
            "non_standard_port",
            "Only standard HTTP and HTTPS ports are allowed.",
        )

    if _is_blocked_literal_host(host):
        raise ControlledFetchError("blocked_address", "URL host resolved to a non-public address.")

    host_for_url = f"[{host}]" if ":" in host else host
    path = parsed.path or "/"
    normalized_url = urlunsplit((scheme, host_for_url, path, parsed.query, ""))
    request_target = urlunsplit(("", "", path, parsed.query, ""))
    return normalized_url, scheme, host, port, request_target


def validate_public_http_url(url: str) -> str:
    """Validate and normalize a public HTTP(S) URL before DNS, proxy, or browser use."""
    normalized_url, _scheme, _host, _port, _request_target = _parse_public_http_url(url)
    return normalized_url


def _target_origin(target: _ResolvedTarget) -> tuple[str, str, int]:
    return (target.scheme.lower(), target.host.lower(), int(target.port))


def _strip_cross_origin_headers(
    headers: Mapping[str, str],
    *,
    scheme_downgrade: bool,
) -> dict[str, str]:
    stripped = (
        _CROSS_ORIGIN_STRIPPED_HEADERS | {"referer"}
        if scheme_downgrade
        else _CROSS_ORIGIN_STRIPPED_HEADERS
    )
    return {
        name: value
        for name, value in headers.items()
        if str(name).strip().lower() not in stripped
    }


def validate_public_http_target(
    url: str,
    *,
    use_system_proxy: bool = True,
    allow_fake_ip_dns: bool | None = None,
) -> str:
    """Validate public HTTP(S) URL syntax AND DNS resolution against non-public IPs."""
    fetcher = ControlledHttpFetcher(
        use_system_proxy=use_system_proxy,
        allow_fake_ip_dns=allow_fake_ip_dns,
    )
    try:
        target = fetcher._resolve_target(url)
        return target.url
    except ControlledFetchError as exc:
        if exc.code != "dns_resolution_failed":
            raise
        normalized_url, scheme, host, _port, _request_target = _parse_public_http_url(url)
        if fetcher._resolve_proxy(scheme, host) is None:
            raise
        return normalized_url


def _host_matches_no_proxy(host: str) -> bool:
    raw = str(os.getenv("NO_PROXY") or os.getenv("no_proxy") or "").strip()
    if not raw:
        return False
    lowered_host = host.strip().rstrip(".").lower()
    literal_ip = _parse_literal_ip(lowered_host)
    for item in raw.split(","):
        token = item.strip().lower()
        if not token:
            continue
        if token == "*":
            return True
        if "/" in token and literal_ip is not None:
            try:
                if literal_ip in ipaddress.ip_network(token, strict=False):
                    return True
            except ValueError:
                pass
            continue
        # Strip optional :port from non-IPv6 entries (or [ipv6]:port).
        if token.startswith("["):
            bracket_end = token.find("]")
            if bracket_end > 1:
                token = token[1:bracket_end]
        elif token.count(":") == 1:
            token = token.split(":", 1)[0]
        candidate = token.lstrip(".").rstrip(".")
        if not candidate:
            continue
        if lowered_host == candidate or lowered_host.endswith("." + candidate):
            return True
    return False


def _host_bypasses_proxy(host: str) -> bool:
    if _host_matches_no_proxy(host):
        return True
    try:
        return bool(urllib.request.proxy_bypass(host))
    except Exception:
        return False


def _discover_system_proxies() -> dict[str, str]:
    """Return active proxy map from environment variables and OS proxy settings."""
    discovered: dict[str, str] = {}
    try:
        os_proxies = urllib.request.getproxies()
    except Exception:
        os_proxies = {}
    for key, value in os_proxies.items():
        cleaned_key = str(key or "").strip().lower()
        cleaned_val = str(value or "").strip()
        if cleaned_key and cleaned_val:
            discovered[cleaned_key] = cleaned_val

    # Explicit environment variables take precedence over OS system settings.
    for env_key, scheme_key in (
        ("http_proxy", "http"),
        ("HTTP_PROXY", "http"),
        ("https_proxy", "https"),
        ("HTTPS_PROXY", "https"),
        ("all_proxy", "all"),
        ("ALL_PROXY", "all"),
    ):
        raw_val = str(os.getenv(env_key, "") or "").strip()
        if raw_val:
            discovered[scheme_key] = raw_val
    return discovered


def _parse_proxy_endpoint(raw_proxy: str) -> _ProxyEndpoint | None:
    cleaned = str(raw_proxy or "").strip()
    if not cleaned:
        return None
    if "://" not in cleaned:
        cleaned = f"http://{cleaned}"
    try:
        parsed = urlsplit(cleaned)
    except ValueError:
        return None
    scheme = parsed.scheme.lower()
    # Explicitly ignore socks/socks4/socks5 entries when picking an HTTP(S) proxy.
    if scheme not in {"http", "https"}:
        return None
    host = (parsed.hostname or "").strip()
    if not host:
        return None
    try:
        port = parsed.port or (443 if scheme == "https" else 80)
    except ValueError:
        return None
    if not 1 <= port <= 65535:
        return None
    auth_header: str | None = None
    if parsed.username is not None:
        user = unquote(parsed.username)
        password = unquote(parsed.password or "")
        token = base64.b64encode(f"{user}:{password}".encode("utf-8")).decode("ascii")
        auth_header = f"Basic {token}"
    return _ProxyEndpoint(scheme=scheme, host=host, port=port, auth_header=auth_header)


def _read_connect_response(sock: socket.socket) -> tuple[int, str]:
    """Read an HTTP proxy CONNECT response header block without over-reading tunnel bytes."""
    buf = bytearray()
    while b"\r\n\r\n" not in buf:
        chunk = sock.recv(1)
        if not chunk:
            raise ControlledFetchError(
                "proxy_connect_failed",
                "HTTP proxy closed the connection before completing CONNECT.",
            )
        buf.extend(chunk)
        if len(buf) > _MAX_CONNECT_HEADER_BYTES:
            raise ControlledFetchError(
                "proxy_connect_failed",
                "HTTP proxy CONNECT response headers exceeded the safety limit.",
            )
    header_text = buf.decode("iso-8859-1", errors="replace")
    status_line = header_text.split("\r\n", 1)[0].strip()
    parts = status_line.split(" ", 2)
    if len(parts) < 2 or not parts[0].upper().startswith("HTTP/"):
        raise ControlledFetchError(
            "proxy_connect_failed",
            "HTTP proxy returned a malformed CONNECT response.",
        )
    try:
        status_code = int(parts[1])
    except ValueError as exc:
        raise ControlledFetchError(
            "proxy_connect_failed",
            "HTTP proxy returned a malformed CONNECT status code.",
        ) from exc
    return status_code, status_line


class ControlledHttpFetcher:
    """Fetch an HTTP(S) URL through a vetted, proxy-aware, bounded transport."""

    def __init__(
        self,
        *,
        timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
        max_response_bytes: int = DEFAULT_MAX_RESPONSE_BYTES,
        max_redirects: int = DEFAULT_MAX_REDIRECTS,
        max_resolved_addresses: int = DEFAULT_MAX_RESOLVED_ADDRESSES,
        use_system_proxy: bool = True,
        allow_fake_ip_dns: bool | None = None,
    ) -> None:
        if timeout_seconds <= 0:
            raise ValueError("timeout_seconds must be positive")
        if max_response_bytes <= 0:
            raise ValueError("max_response_bytes must be positive")
        if max_redirects < 0:
            raise ValueError("max_redirects cannot be negative")
        if max_resolved_addresses <= 0:
            raise ValueError("max_resolved_addresses must be positive")
        self.timeout_seconds = timeout_seconds
        self.max_response_bytes = max_response_bytes
        self.max_redirects = max_redirects
        self.max_resolved_addresses = max_resolved_addresses
        self.use_system_proxy = use_system_proxy
        self.allow_fake_ip_dns = allow_fake_ip_dns

    def _resolve_proxy(self, scheme: str, host: str) -> _ProxyEndpoint | None:
        if not self.use_system_proxy or _system_proxy_disabled():
            return None
        if _host_bypasses_proxy(host):
            return None
        proxies = _discover_system_proxies()
        if not proxies:
            return None
        order = ("https", "http", "all") if scheme == "https" else ("http", "https", "all")
        for key in order:
            raw = proxies.get(key)
            if not raw:
                continue
            endpoint = _parse_proxy_endpoint(raw)
            if endpoint is not None:
                return endpoint
        return None

    def _fake_ip_allowed(self, host: str = "") -> bool:
        if self.allow_fake_ip_dns is not None:
            return bool(self.allow_fake_ip_dns)
        if _env_truthy("TRAINER_ALLOW_FAKE_IP_DNS"):
            return True
        if _system_proxy_disabled():
            return False
        if host and _host_bypasses_proxy(host):
            return False
        return bool(_discover_system_proxies())

    def fetch(
        self,
        url: str,
        *,
        network_enabled: bool,
        headers: Mapping[str, str] | None = None,
        header_resolver: Callable[[str, Mapping[str, str]], Mapping[str, str]] | None = None,
    ) -> ControlledFetchResponse:
        if not network_enabled:
            raise ControlledFetchError(
                "network_disabled",
                "Network source acquisition is disabled by Trainer configuration.",
            )

        current_url = str(url or "").strip()
        base_headers: dict[str, str] = dict(headers or {})
        previous_origin: tuple[str, str, int] | None = None
        deadline = time.monotonic() + self.timeout_seconds
        for redirect_count in range(self.max_redirects + 1):
            self._remaining_timeout(deadline)
            try:
                target = self._resolve_target(current_url)
            except ControlledFetchError as exc:
                if exc.code != "dns_resolution_failed":
                    raise
                normalized_url, scheme, host, port, request_target = _parse_public_http_url(current_url)
                if "." not in host and ":" not in host:
                    raise
                if self._resolve_proxy(scheme, host) is None:
                    raise
                # Corporate/VPN environments may leave public DNS resolution solely to the HTTP proxy.
                target = _ResolvedTarget(
                    url=normalized_url,
                    scheme=scheme,
                    host=host,
                    port=port,
                    request_target=request_target,
                    addresses=(),
                )
            current_origin = _target_origin(target)
            if previous_origin is not None and current_origin != previous_origin:
                scheme_downgrade = previous_origin[0] == "https" and current_origin[0] == "http"
                base_headers = _strip_cross_origin_headers(
                    base_headers,
                    scheme_downgrade=scheme_downgrade,
                )
            previous_origin = current_origin
            hop_headers: Mapping[str, str] = (
                header_resolver(target.url, dict(base_headers))
                if header_resolver is not None
                else base_headers
            )
            status, response_headers, body = self._request_once(
                target,
                headers=hop_headers,
                deadline=deadline,
            )
            if status not in _REDIRECT_STATUSES:
                return ControlledFetchResponse(
                    body=body,
                    final_url=target.url,
                    status=status,
                    headers=response_headers,
                    fetched_at=datetime.now(UTC).isoformat(),
                )

            location = response_headers.get("location", "").strip()
            if not location:
                raise ControlledFetchError("redirect_missing_location", "Redirect response did not include a Location header.")
            if redirect_count >= self.max_redirects:
                raise ControlledFetchError("redirect_limit", "URL redirect limit was reached.")
            current_url = urljoin(target.url, location)

        raise ControlledFetchError("redirect_limit", "URL redirect limit was reached.")

    def _resolve_target(self, url: str) -> _ResolvedTarget:
        normalized_url, scheme, host, port, request_target = _parse_public_http_url(url)
        host_is_literal_ip = _parse_literal_ip(host) is not None
        allow_fake_ip = (not host_is_literal_ip) and self._fake_ip_allowed(host)

        try:
            records = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except socket.gaierror as exc:
            raise ControlledFetchError("dns_resolution_failed", "URL host could not be resolved.") from exc

        addresses: list[_ResolvedAddress] = []
        seen: set[tuple[int, tuple[object, ...]]] = set()
        for family, _socktype, protocol, _canonical_name, sockaddr in records:
            if not sockaddr:
                continue
            ip_text = str(sockaddr[0]).split("%", 1)[0]
            try:
                address = ipaddress.ip_address(ip_text)
            except ValueError as exc:
                raise ControlledFetchError("invalid_resolution", "URL host resolved to an invalid address.") from exc
            if _is_non_public_address(address):
                if not (allow_fake_ip and _is_fake_ip_address(address)):
                    raise ControlledFetchError("blocked_address", "URL host resolved to a non-public address.")
            normalized_sockaddr = tuple(sockaddr)
            identity = (family, normalized_sockaddr)
            if identity in seen:
                continue
            seen.add(identity)
            if len(addresses) >= self.max_resolved_addresses:
                raise ControlledFetchError(
                    "dns_too_many_addresses",
                    "URL host resolved to too many public addresses.",
                )
            addresses.append(
                _ResolvedAddress(
                    family=family,
                    protocol=protocol,
                    sockaddr=normalized_sockaddr,
                )
            )

        if not addresses:
            raise ControlledFetchError("dns_no_addresses", "URL host did not resolve to a connectable public address.")

        return _ResolvedTarget(
            url=normalized_url,
            scheme=scheme,
            host=host,
            port=port,
            request_target=request_target,
            addresses=tuple(addresses),
        )

    def _request_once(
        self,
        target: _ResolvedTarget,
        *,
        headers: Mapping[str, str] | None,
        deadline: float | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        proxy = self._resolve_proxy(target.scheme, target.host)
        if proxy is not None:
            return self._request_via_proxy(
                target,
                proxy,
                headers=headers,
                deadline=deadline,
            )

        sock = self._connect_verified(target, deadline=deadline)
        connection = http.client.HTTPConnection(
            target.host,
            target.port,
            timeout=self._remaining_timeout(deadline),
        )
        connection.sock = sock
        return self._execute_http_request(
            connection,
            sock,
            request_target=target.request_target,
            request_headers=self._request_headers(headers),
            deadline=deadline,
        )

    def _connect_proxy_socket(
        self,
        proxy: _ProxyEndpoint,
        *,
        deadline: float | None = None,
    ) -> socket.socket:
        timeout = min(self._remaining_timeout(deadline), 10.0)
        try:
            sock = socket.create_connection((proxy.host, proxy.port), timeout=timeout)
        except socket.timeout as exc:
            raise ControlledFetchError("timeout", "Proxy connection timed out.") from exc
        except OSError as exc:
            raise ControlledFetchError("connection_failed", "Could not connect to the configured HTTP proxy.") from exc
        if proxy.scheme == "https":
            try:
                sock.settimeout(self._remaining_timeout(deadline))
                context = _create_tls_context()
                return context.wrap_socket(sock, server_hostname=proxy.host)
            except ssl.SSLError as exc:
                sock.close()
                raise ControlledFetchError("tls_failed", "Proxy TLS handshake failed.") from exc
            except OSError as exc:
                sock.close()
                raise ControlledFetchError("connection_failed", "Proxy TLS connection failed.") from exc
        return sock

    def _request_via_proxy(
        self,
        target: _ResolvedTarget,
        proxy: _ProxyEndpoint,
        *,
        headers: Mapping[str, str] | None,
        deadline: float | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        sock = self._connect_proxy_socket(proxy, deadline=deadline)
        request_headers = self._request_headers(headers)

        if target.scheme == "https":
            connect_host = f"[{target.host}]" if ":" in target.host else target.host
            authority = f"{connect_host}:{target.port}"
            connect_lines = [
                f"CONNECT {authority} HTTP/1.1",
                f"Host: {authority}",
                "User-Agent: Trainer/1.0 controlled-source-fetch",
                "Proxy-Connection: Keep-Alive",
            ]
            if proxy.auth_header:
                connect_lines.append(f"Proxy-Authorization: {proxy.auth_header}")
            connect_payload = ("\r\n".join(connect_lines) + "\r\n\r\n").encode("ascii")
            try:
                sock.settimeout(self._remaining_timeout(deadline))
                sock.sendall(connect_payload)
                proxy_status, _status_line = _read_connect_response(sock)
                if proxy_status != 200:
                    raise ControlledFetchError(
                        "proxy_connect_failed",
                        f"HTTP proxy CONNECT failed with HTTP {proxy_status}.",
                        status_code=proxy_status,
                    )
                context = _create_tls_context()
                tls_sock = context.wrap_socket(sock, server_hostname=target.host)
            except ControlledFetchError:
                sock.close()
                raise
            except socket.timeout as exc:
                sock.close()
                raise ControlledFetchError("timeout", "Proxy HTTPS tunnel timed out.") from exc
            except ssl.SSLError as exc:
                sock.close()
                raise ControlledFetchError("tls_failed", "URL TLS validation failed.") from exc
            except OSError as exc:
                sock.close()
                raise ControlledFetchError("connection_failed", "Proxy HTTPS tunnel failed.") from exc

            connection = http.client.HTTPConnection(
                target.host,
                target.port,
                timeout=self._remaining_timeout(deadline),
            )
            connection.sock = tls_sock
            return self._execute_http_request(
                connection,
                tls_sock,
                request_target=target.request_target,
                request_headers=request_headers,
                deadline=deadline,
            )

        # Plain HTTP over HTTP proxy: send absolute-form URL and explicit target Host header.
        proxy_headers = dict(request_headers)
        host_header = f"[{target.host}]" if ":" in target.host else target.host
        proxy_headers["Host"] = host_header
        if proxy.auth_header:
            proxy_headers["Proxy-Authorization"] = proxy.auth_header
        connection = http.client.HTTPConnection(
            proxy.host,
            proxy.port,
            timeout=self._remaining_timeout(deadline),
        )
        connection.sock = sock
        return self._execute_http_request(
            connection,
            sock,
            request_target=target.url,
            request_headers=proxy_headers,
            deadline=deadline,
        )

    def _execute_http_request(
        self,
        connection: http.client.HTTPConnection,
        sock: socket.socket,
        *,
        request_target: str,
        request_headers: Mapping[str, str],
        deadline: float | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        try:
            sock.settimeout(self._remaining_timeout(deadline))
            connection.request("GET", request_target, headers=dict(request_headers))
            response = connection.getresponse()
            response_headers = {
                str(name).lower(): str(value)
                for name, value in response.getheaders()
            }
            status = int(response.status)
            if status in _REDIRECT_STATUSES:
                return status, response_headers, b""
            if status < 200 or status >= 300:
                raise ControlledFetchError(
                    "http_status",
                    f"URL request returned HTTP {status}.",
                    status_code=status,
                )
            body = self._read_bounded_body(
                response,
                response_headers,
                deadline=deadline,
                sock=sock,
            )
            if response_headers.get("content-encoding", "").strip().lower() == "gzip" and body:
                body = self._decompress_gzip_bounded(body)
            return status, response_headers, body
        except ControlledFetchError:
            raise
        except socket.timeout as exc:
            raise ControlledFetchError("timeout", "URL request timed out.") from exc
        except ssl.SSLError as exc:
            raise ControlledFetchError("tls_failed", "URL TLS validation failed.") from exc
        except (http.client.HTTPException, OSError, ValueError) as exc:
            raise ControlledFetchError("request_failed", "URL request failed.") from exc
        finally:
            connection.close()

    def _decompress_gzip_bounded(self, raw: bytes) -> bytes:
        try:
            import io

            with gzip.GzipFile(fileobj=io.BytesIO(raw)) as gz:
                data = gz.read(self.max_response_bytes + 1)
            if len(data) > self.max_response_bytes:
                raise ControlledFetchError("response_too_large", "URL response exceeded Trainer's size limit.")
            return data
        except ControlledFetchError:
            raise
        except OSError:
            return raw

    def _connect_verified(
        self,
        target: _ResolvedTarget,
        *,
        deadline: float | None = None,
    ) -> socket.socket:
        failures: list[Exception] = []
        # Prefer IPv4. getaddrinfo commonly returns AAAA first; on a host with
        # no working IPv6 route the first connect would consume the whole
        # deadline and the IPv4 address would never be tried. The vetted
        # address list is unchanged — only the attempt order is.
        ordered = sorted(
            target.addresses,
            key=lambda address: 0 if address.family == socket.AF_INET else 1,
        )
        for address in ordered:
            sock = socket.socket(address.family, socket.SOCK_STREAM, address.protocol)
            try:
                sock.settimeout(min(self._remaining_timeout(deadline), 5.0))
                sock.connect(address.sockaddr)
                if target.scheme == "https":
                    context = _create_tls_context()
                    return context.wrap_socket(sock, server_hostname=target.host)
                return sock
            except (OSError, ssl.SSLError) as exc:
                failures.append(exc)
                sock.close()
        if failures and isinstance(failures[-1], socket.timeout):
            raise ControlledFetchError("timeout", "URL connection timed out.") from failures[-1]
        raise ControlledFetchError("connection_failed", "URL host could not be reached through a verified address.")

    def _read_bounded_body(
        self,
        response: http.client.HTTPResponse,
        headers: Mapping[str, str],
        *,
        deadline: float | None = None,
        sock: socket.socket | None = None,
    ) -> bytes:
        content_length = headers.get("content-length", "").strip()
        if content_length:
            try:
                if int(content_length) > self.max_response_bytes:
                    raise ControlledFetchError("response_too_large", "URL response exceeded Trainer's size limit.")
            except ValueError:
                pass

        chunks: list[bytes] = []
        total = 0
        while True:
            if sock is not None:
                sock.settimeout(self._remaining_timeout(deadline))
            remaining = self.max_response_bytes - total
            chunk = response.read(min(64 * 1024, remaining + 1))
            if not chunk:
                break
            total += len(chunk)
            if total > self.max_response_bytes:
                raise ControlledFetchError("response_too_large", "URL response exceeded Trainer's size limit.")
            chunks.append(chunk)
        return b"".join(chunks)

    def _remaining_timeout(self, deadline: float | None) -> float:
        if deadline is None:
            return self.timeout_seconds
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ControlledFetchError("timeout", "URL request timed out.")
        return remaining

    @staticmethod
    def _request_headers(extra_headers: Mapping[str, str] | None) -> dict[str, str]:
        headers = {
            "User-Agent": "Trainer/1.0 controlled-source-fetch",
            "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
        }
        forbidden = {"host", "connection", "content-length", "transfer-encoding"}
        for name, value in (extra_headers or {}).items():
            normalized_name = str(name).strip()
            if not normalized_name or normalized_name.lower() in forbidden:
                continue
            headers[normalized_name] = str(value)
        return headers


def fetch_url(
    url: str,
    *,
    network_enabled: bool,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    max_response_bytes: int = DEFAULT_MAX_RESPONSE_BYTES,
    max_redirects: int = DEFAULT_MAX_REDIRECTS,
    headers: Mapping[str, str] | None = None,
    header_resolver: Callable[[str, Mapping[str, str]], Mapping[str, str]] | None = None,
    use_system_proxy: bool = True,
) -> ControlledFetchResponse:
    """Fetch a source only when the caller explicitly has network authority."""

    return ControlledHttpFetcher(
        timeout_seconds=timeout_seconds,
        max_response_bytes=max_response_bytes,
        max_redirects=max_redirects,
        use_system_proxy=use_system_proxy,
    ).fetch(
        url,
        network_enabled=network_enabled,
        headers=headers,
        header_resolver=header_resolver,
    )
