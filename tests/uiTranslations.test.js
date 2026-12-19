import test from "node:test";
import assert from "node:assert/strict";
import {
  localeForLanguage,
  normalizeLanguage,
  supportedLanguages,
  translateText
} from "../src/i18n/translations.js";

test("CareLoop UI language codes normalize and map to Indian locales", () => {
  assert.equal(normalizeLanguage("HI-in"), "hi");
  assert.equal(normalizeLanguage("unknown"), "en");
  assert.equal(localeForLanguage("ta"), "ta-IN");
});

test("all supported UI languages translate shared navigation and fall back safely", () => {
  for (const { code } of supportedLanguages) {
    assert.ok(translateText("Overview", code));
    assert.ok(translateText("Enter a patient name and a valid age (1–120).", code));
    assert.ok(translateText("CareLoop — Everyday care, more connected", code));
    assert.ok(translateText("Today, at a glance", code));
    assert.ok(translateText("A calmer way to coordinate everyday care for the people who matter.", code));
    assert.ok(translateText("Acknowledge", code));
  }
  assert.equal(translateText("An untranslated clinical value", "hi"), "An untranslated clinical value");
  assert.equal(translateText("Overview", "en"), "Overview");
});

test("dynamic dashboard counts use the selected language and locale", () => {
  assert.match(translateText("2 medicines", "hi"), /दवाइयाँ/);
  assert.match(translateText("3 patient profiles", "ta"), /நோயாளர் சுயவிவரங்கள்/);
  assert.doesNotMatch(translateText("All medicines (4)", "bn"), /All medicines/);
});
