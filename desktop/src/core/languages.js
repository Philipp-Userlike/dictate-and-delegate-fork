'use strict';
// Port of Languages.java: the languages translating offers, the common ones first, the rest behind "More".

const language = (code, flag, name, english) => Object.freeze({ code, flag, name, english });

const ALL = Object.freeze([
  language('en', '🇬🇧', 'English', 'English'),
  language('de', '🇩🇪', 'Deutsch', 'German'),
  language('es', '🇪🇸', 'Español', 'Spanish'),
  language('fr', '🇫🇷', 'Français', 'French'),
  language('it', '🇮🇹', 'Italiano', 'Italian'),
  language('pt', '🇵🇹', 'Português', 'Portuguese'),
  language('tr', '🇹🇷', 'Türkçe', 'Turkish'),
  language('ar', '🌐', 'العربية', 'Arabic'),
  language('pl', '🇵🇱', 'Polski', 'Polish'),
  language('ru', '🇷🇺', 'Русский', 'Russian'),
  language('uk', '🇺🇦', 'Українська', 'Ukrainian'),
  language('nl', '🇳🇱', 'Nederlands', 'Dutch'),
  language('el', '🇬🇷', 'Ελληνικά', 'Greek'),
  language('ro', '🇷🇴', 'Română', 'Romanian'),
  language('zh', '🇨🇳', '中文', 'Chinese'),
  language('ja', '🇯🇵', '日本語', 'Japanese'),
  language('hi', '🇮🇳', 'हिन्दी', 'Hindi'),
]);

function of(code) {
  return ALL.find((l) => l.code === code) || language(code || '', '🌐', code || '', code || 'Unknown language');
}

const known = (code) => ALL.some((l) => l.code === code);

/** The code of a language given as code or English name; "" when it isn't one of these. */
function code(text) {
  const t = String(text == null ? '' : text).toLowerCase();
  const l = ALL.find((x) => x.code === t || x.english.toLowerCase() === t);
  return l ? l.code : '';
}

const english = (c) => of(c).english;

module.exports = { ALL, of, known, code, english };
