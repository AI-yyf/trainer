"""Unified resource ingestion, extraction, chunking, and URL intake."""
from __future__ import annotations

import logging
from collections import defaultdict as defaultdict
from dataclasses import dataclass as dataclass
from dataclasses import replace as replace
from hashlib import sha256 as sha256
from pathlib import Path as Path
from typing import Any as Any
from typing import Iterable as Iterable
from typing import Protocol as Protocol

from ....network_fetch import ControlledFetchError as ControlledFetchError
from ....network_fetch import ControlledFetchResponse as ControlledFetchResponse
from ....network_fetch import fetch_url as fetch_url
from .canonical import MAX_ZIP_MEMBER_BYTES as MAX_ZIP_MEMBER_BYTES
from .canonical import CanonicalParseError as CanonicalParseError
from .canonical import build_canonical_document as build_canonical_document
from .canonical import html_to_markdown as html_to_markdown
from .canonical import html_to_text as html_to_text
from .canonical import optional_import as optional_import
from .canonical import read_bounded_local_bytes as read_bounded_local_bytes
from .canonical import read_epub_package as read_epub_package
from .canonical import read_zip_member_bounded as read_zip_member_bounded
from .ingest_extract import _build_pdf_paragraph_anchors as _build_pdf_paragraph_anchors
from .ingest_extract import _chunk_code as _chunk_code
from .ingest_extract import _extract_canonical_text as _extract_canonical_text
from .ingest_extract import _extract_code as _extract_code
from .ingest_extract import _extract_epub_text as _extract_epub_text
from .ingest_extract import _extract_image_stub as _extract_image_stub
from .ingest_extract import _extract_pdf_text as _extract_pdf_text
from .ingest_extract import _extract_spreadsheet_text as _extract_spreadsheet_text
from .ingest_extract import _extract_text as _extract_text
from .ingest_network import _BLOCKED_FETCH_CODES as _BLOCKED_FETCH_CODES
from .ingest_network import _TRAFILATURA_UNSET as _TRAFILATURA_UNSET
from .ingest_network import ExtractedContent as ExtractedContent
from .ingest_network import PdfSourceDetected as PdfSourceDetected
from .ingest_network import SourceTooLarge as SourceTooLarge
from .ingest_network import _extract_url as _extract_url
from .ingest_network import _html_to_text as _html_to_text
from .ingest_network import _trafilatura as _trafilatura
from .ingest_network import _trafilatura_module as _trafilatura_module
from .ingest_network import extract_from_url as extract_from_url
from .ingest_pipeline import MAX_FOLDER_INGEST_ITEMS as MAX_FOLDER_INGEST_ITEMS
from .ingest_pipeline import IngestService as IngestService
from .ingest_pipeline import ResourceIngestor as ResourceIngestor
from .ingest_pipeline import chunk_resource_text as chunk_resource_text
from .ingest_pipeline import detect_resource_kind as detect_resource_kind
from .ingest_pipeline import ingest_folder_resource as ingest_folder_resource
from .ingest_registry import ResourceRegistry as ResourceRegistry
from .ingest_registry import ResourceRegistryProtocol as ResourceRegistryProtocol
from .models import IndexStatus as IndexStatus
from .models import IngestionRequest as IngestionRequest
from .models import IngestionResult as IngestionResult
from .models import IngestionSummary as IngestionSummary
from .models import IngestStatus as IngestStatus
from .models import ResourceChunk as ResourceChunk
from .models import ResourceKind as ResourceKind
from .models import ResourceRecord as ResourceRecord
from .models import VisionPayload as VisionPayload
from .models import utc_now as utc_now
from .ocr import ocr_image_bytes as ocr_image_bytes
from .pdf_worker import PdfWorkerError as PdfWorkerError
from .pdf_worker import call_pdf_worker as call_pdf_worker
from .preview import get_structured_preview_markdown as get_structured_preview_markdown

logger = logging.getLogger(__name__)

__all__ = [
    "ExtractedContent",
    "IngestService",
    "IngestionRequest",
    "IngestionResult",
    "IngestionSummary",
    "MAX_FOLDER_INGEST_ITEMS",
    "PdfSourceDetected",
    "ResourceIngestor",
    "ResourceRegistry",
    "ResourceRegistryProtocol",
    "SourceTooLarge",
    "VisionPayload",
    "chunk_resource_text",
    "detect_resource_kind",
    "extract_from_url",
    "fetch_url",
    "ingest_folder_resource",
]
