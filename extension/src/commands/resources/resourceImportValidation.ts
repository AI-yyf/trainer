import * as path from 'node:path';
import type { ComposerLanguage } from '../../../../shared/src/types';
import { hostCommandCopy } from '../hostCommandCopy';
import {
  RESOURCE_UPLOAD_KINDS,
  SUPPORTED_RESOURCE_EXTENSIONS,
  type InlineResourceUpload,
  type ResourceSourceMode,
  type ResourceUploadKind,
} from './shared';

export function validateResourceUrl(
  value: string,
  lang: ComposerLanguage = 'en-US',
): string | undefined {
  if (!value.trim()) {
    return hostCommandCopy(lang, 'resourceUrlValidateEmpty');
  }
  try {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol)) {
      return hostCommandCopy(lang, 'resourceUrlValidateHttp');
    }
  } catch {
    return hostCommandCopy(lang, 'resourceUrlValidateInvalid');
  }
  return undefined;
}

export function shouldSkipDirectory(name: string): boolean {
  return [
    'node_modules',
    'dist',
    'build',
    '.git',
    '.next',
    '.nuxt',
    '.turbo',
    'coverage',
    '.venv',
    'venv',
    '__pycache__',
  ].includes(name);
}

export function isSupportedResourceFile(filePath: string): boolean {
  return SUPPORTED_RESOURCE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export function detectResourceKind(filePath: string): ResourceUploadKind {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === '.pdf') {
    return 'pdf';
  }
  if (extension === '.epub') {
    return 'epub';
  }
  if (['.docx', '.docm'].includes(extension)) {
    return 'docx';
  }
  if (['.pptx', '.pptm'].includes(extension)) {
    return 'pptx';
  }
  if (['.html', '.htm', '.xhtml'].includes(extension)) {
    return 'html';
  }
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].includes(extension)) {
    return 'image';
  }
  if (['.md', '.markdown'].includes(extension)) {
    return 'markdown';
  }
  if (
    ['.py', '.ts', '.tsx', '.js', '.jsx', '.json', '.yaml', '.yml', '.toml', '.ipynb'].includes(
      extension,
    )
  ) {
    return 'code';
  }
  if (['.txt', '.rst'].includes(extension)) {
    return 'text';
  }
  if (['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v'].includes(extension)) {
    return 'video';
  }
  return 'text';
}

export function parseInlineResourceUploads(
  payload: unknown,
  lang: ComposerLanguage = 'en-US',
): {
  uploads: InlineResourceUpload[];
  error?: string;
} {
  if (!payload || typeof payload !== 'object' || !('uploads' in payload)) {
    return { uploads: [] };
  }

  const rawUploads = (payload as { uploads?: unknown }).uploads;
  if (!Array.isArray(rawUploads) || rawUploads.length === 0) {
    return { uploads: [], error: hostCommandCopy(lang, 'inlineResourcesEmpty') };
  }

  const uploads: InlineResourceUpload[] = [];
  for (let index = 0; index < rawUploads.length; index += 1) {
    const parsed = parseInlineResourceUpload(rawUploads[index], index, lang);
    if (typeof parsed === 'string') {
      return { uploads: [], error: parsed };
    }
    uploads.push(parsed);
  }

  return { uploads };
}

function parseInlineResourceUpload(
  value: unknown,
  index: number,
  lang: ComposerLanguage = 'en-US',
): InlineResourceUpload | string {
  if (!value || typeof value !== 'object') {
    return hostCommandCopy(lang, 'inlineResourceNotObject', { index: index + 1 });
  }

  const record = value as {
    kind?: unknown;
    name?: unknown;
    source?: unknown;
    content?: unknown;
    contentEncoding?: unknown;
    tags?: unknown;
    sourceType?: unknown;
    sourceItems?: unknown;
  };
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  if (!name) {
    return hostCommandCopy(lang, 'inlineResourceMissingName', { index: index + 1 });
  }
  const source = typeof record.source === 'string' ? record.source.trim() : '';
  if (!source) {
    return hostCommandCopy(lang, 'inlineResourceMissingSource', { index: index + 1 });
  }

  const sourceType =
    record.sourceType === 'file' || record.sourceType === 'folder' || record.sourceType === 'url'
      ? record.sourceType
      : /^https?:\/\//i.test(source)
      ? 'url'
      : 'file';
  const inferredKind = sourceType === 'url' ? 'url' : detectResourceKind(name || source);
  const kind =
    typeof record.kind === 'string' && RESOURCE_UPLOAD_KINDS.has(record.kind as ResourceUploadKind)
      ? (record.kind as ResourceUploadKind)
      : inferredKind;

  if (kind === 'url') {
    const validationError = validateResourceUrl(source, lang);
    if (validationError) {
      return hostCommandCopy(lang, 'inlineResourceInvalidUrl', {
        index: index + 1,
        error: validationError,
      });
    }
  }

  const tags = Array.isArray(record.tags)
    ? record.tags.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  const sourceItems = Array.isArray(record.sourceItems)
    ? record.sourceItems.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0,
      )
    : [];

  return {
    kind,
    name,
    source,
    content: typeof record.content === 'string' ? record.content : undefined,
    contentEncoding:
      record.contentEncoding === 'utf-8' || record.contentEncoding === 'base64'
        ? record.contentEncoding
        : undefined,
    tags,
    sourceType,
    sourceItems,
  };
}

export function resolveInlineUploadMode(
  uploads: InlineResourceUpload[],
  directMode: ResourceSourceMode | undefined,
): ResourceSourceMode {
  if (directMode) {
    return directMode;
  }
  if (uploads.every((upload) => upload.sourceType === 'url' || upload.kind === 'url')) {
    return 'url';
  }
  if (uploads.some((upload) => upload.sourceType === 'folder')) {
    return 'folder';
  }
  return 'files';
}
