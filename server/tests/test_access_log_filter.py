from __future__ import annotations

import logging

from app.platform.access_log_filter import RetiredRouteAccessLogFilter


def _record(msg: str) -> logging.LogRecord:
    return logging.LogRecord(
        name="uvicorn.access",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg=msg,
        args=(),
        exc_info=None,
    )


def test_filter_suppresses_retired_401_and_404_and_rate_limits_summary(caplog) -> None:
    flt = RetiredRouteAccessLogFilter(interval_seconds=600.0)
    with caplog.at_level(logging.INFO, logger="trainer.access_filter"):
        assert flt.filter(_record('127.0.0.1:5000 - "GET /browser/relay/next HTTP/1.1" 401')) is False
        assert flt.filter(_record('127.0.0.1:5000 - "GET /browser/relay/next HTTP/1.1" 401')) is False
        assert flt.filter(_record('127.0.0.1:5000 - "GET /browser/status HTTP/1.1" 404')) is False
        # Active /v1/ routes and 200 responses always pass through.
        assert flt.filter(_record('127.0.0.1:5000 - "GET /v1/browser/status HTTP/1.1" 401')) is True
        assert flt.filter(_record('127.0.0.1:5000 - "GET /browser/status HTTP/1.1" 200')) is True

    summaries = [rec.getMessage() for rec in caplog.records]
    assert len(summaries) == 2
    assert "/browser/relay/next" in summaries[0]
    assert "/browser/status" in summaries[1]
