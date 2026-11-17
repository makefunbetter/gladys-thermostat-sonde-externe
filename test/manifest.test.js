// Garde-fous sur le manifeste : les règles que l'indexeur du store vérifie,
// plus la cohérence avec le code (valeurs par défaut, version).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { DEFAULTS } from '../src/config.js';

const manifest = JSON.parse(
  await readFile(new URL('../gladys-assistant-integration.json', import.meta.url), 'utf8'),
);
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

test('la version du manifeste est celle du package, et l’image est taguée avec', () => {
  assert.equal(manifest.version, pkg.version);
  assert.ok(manifest.docker_image.endsWith(`:${pkg.version}`));
});

test('nom de 3 à 30 caractères, descriptions de 10 à 100 caractères', () => {
  assert.ok(manifest.name.length >= 3 && manifest.name.length <= 30);
  assert.ok(manifest.description.en);
  for (const text of Object.values(manifest.description)) {
    assert.ok(text.length >= 10 && text.length <= 100, text);
  }
});

test('catégories du catalogue : 1 à 3, avec Gladys >= 4.86.0', () => {
  assert.ok(manifest.categories.length >= 1 && manifest.categories.length <= 3);
  const [, major, minor] = /(\d+)\.(\d+)/.exec(manifest.gladys_version).map(Number);
  assert.ok(major > 4 || (major === 4 && minor >= 86));
});

test('champs : clé valide, libellé anglais, placeholders multilingues', () => {
  for (const field of manifest.config_schema) {
    assert.match(field.key, /^[a-z0-9_]+$/);
    assert.ok(field.label?.en, `${field.key} : libellé anglais manquant`);
    if (field.placeholder !== undefined) {
      assert.equal(typeof field.placeholder, 'object', `${field.key} : placeholder multilingue`);
      assert.ok(field.placeholder.en);
    }
  }
});

test('les sections sont purement descriptives', () => {
  for (const section of manifest.config_schema.filter((f) => f.type === 'section')) {
    assert.equal(section.required, undefined);
    assert.equal(section.default, undefined);
    for (const text of Object.values(section.description)) assert.ok(text.length <= 1000);
  }
});

test('les valeurs par défaut du manifeste sont celles du code', () => {
  for (const field of manifest.config_schema.filter((f) => f.default !== undefined)) {
    assert.ok(field.key in DEFAULTS, `${field.key} absent de DEFAULTS`);
    assert.equal(field.default, DEFAULTS[field.key], field.key);
  }
});

test('documentation FR et EN présentes (300 caractères minimum)', async () => {
  for (const lang of ['fr', 'en']) {
    const { size } = await stat(new URL(`../docs/${lang}.md`, import.meta.url));
    assert.ok(size >= 300);
  }
});
