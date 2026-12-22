'use strict';

// On Android, Pocket's window makes room for the on-screen keyboard once.
// The activity resizes for it (adjustResize, with edge-to-edge opted out),
// so Capacitor's SystemBars must not pad the page for the keyboard as well:
// on some phones (a Nothing Phone 2 on Android 16, #356) both happened and
// a keyboard-sized empty band sat between the page and the keyboard.
// pocket.css's --kb stays 0 on Android for the same reason (#142).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.join(__dirname, '..');

test('Capacitor leaves the keyboard\'s room to Android', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'pocket', 'capacitor.config.json'), 'utf8'));
  assert.equal(config.plugins.SystemBars.insetsHandling, 'disable');
  assert.equal(config.plugins.SystemBars.hidden, true, 'the bars stay hidden');
  assert.equal(config.plugins.Keyboard.resize, 'none');
});

test('the Android window resizes for the keyboard itself', () => {
  const manifest = fs.readFileSync(path.join(root, 'pocket', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8');
  assert.match(manifest, /android:windowSoftInputMode="adjustResize"/);
  assert.match(manifest, /android:windowOptOutEdgeToEdgeEnforcement="true"/);
});
