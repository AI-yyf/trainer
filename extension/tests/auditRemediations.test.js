'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..');

test('teachingDecisionMapper maps closed-book assessment fields cleanly', () => {
  const { mapTeachingDecisionFromSnapshot } = require(
    path.join(repoRoot, 'extension', 'dist', 'shared', 'src', 'teachingDecisionMapper.js'),
  );
  const mapped = mapTeachingDecisionFromSnapshot({
    mode: 'guided',
    reason: 'Recall check',
    primary_goal: 'Explain invariants',
    lesson_shape: 'short',
    tone_profile: 'steady',
    closed_book_assessment: true,
    assessment_revealed_answer: false,
  });
  assert.equal(mapped.mode, 'guided');
  assert.equal(mapped.toneProfile, 'steady');
  assert.equal(mapped.closedBookAssessment, true);
  assert.equal(mapped.assessmentRevealedAnswer, false);
});

test('sendIntelligence resolves /plan and /计划 to explicit plan intent', () => {
  const { analyzeSendIntent } = require(
    path.join(repoRoot, 'extension', 'dist', 'shared', 'src', 'sendIntelligence.js'),
  );
  const baseInput = {
    activeView: 'coach',
    relatedFilesCount: 0,
    includeCurrentFile: true,
    includeSelection: false,
    includeDiagnostics: false,
    includeRelatedFiles: false,
    contextDetail: 'focused',
  };
  const zh = analyzeSendIntent({ ...baseInput, draft: '/计划 深入学习 Rust 所有权' });
  assert.equal(zh.intent, 'plan');
  assert.equal(zh.intentSource, 'explicit');

  const en = analyzeSendIntent({ ...baseInput, draft: '/plan study async IO' });
  assert.equal(en.intent, 'plan');
  assert.equal(en.intentSource, 'explicit');
});

test('pdfjsViewer uses option priority, opens locally even in untrusted workspaces, and legacy provider is deleted', () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'extension', 'package.json'), 'utf8'),
  );
  const customEditor = (pkg.contributes?.customEditors || []).find(
    (entry) => entry.viewType === 'trainer.pdfViewer',
  );
  assert.ok(customEditor);
  assert.equal(customEditor.priority, 'option');

  assert.equal(
    fs.existsSync(path.join(repoRoot, 'extension', 'src', 'pdf', 'pdfStudyEditorProvider.ts')),
    false,
  );
  const pdfProviderSrc = fs.readFileSync(
    path.join(repoRoot, 'extension', 'src', 'features', 'pdf', 'pdfjsViewer.ts'),
    'utf8',
  );
  assert.equal(pdfProviderSrc.includes('canOpenPdfLocally'), true);
  assert.equal(pdfProviderSrc.includes('pdfjs-dist'), true);
});

test('browser extension manifest includes extensionless arXiv PDF URLs', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'browser-extension', 'manifest.json'), 'utf8'),
  );
  const pdfScript = (manifest.content_scripts || []).find((entry) =>
    (entry.js || []).includes('pdf-float.js'),
  );
  assert.ok(pdfScript);
  assert.equal(pdfScript.matches.includes('*://arxiv.org/pdf/*'), true);
});
