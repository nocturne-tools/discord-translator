/* Languages offered in the pickers. Codes are BCP 47; Google and Chrome's on-device translator both accept them. */
const NT_LANGS = [
  ['ar', 'Arabic'], ['bg', 'Bulgarian'], ['bn', 'Bengali'], ['cs', 'Czech'], ['da', 'Danish'],
  ['de', 'German'], ['el', 'Greek'], ['en', 'English'], ['es', 'Spanish'], ['et', 'Estonian'],
  ['fa', 'Persian'], ['fi', 'Finnish'], ['fil', 'Filipino'], ['fr', 'French'], ['he', 'Hebrew'],
  ['hi', 'Hindi'], ['hr', 'Croatian'], ['hu', 'Hungarian'], ['id', 'Indonesian'], ['it', 'Italian'],
  ['ja', 'Japanese'], ['ko', 'Korean'], ['lt', 'Lithuanian'], ['lv', 'Latvian'], ['ms', 'Malay'],
  ['nl', 'Dutch'], ['no', 'Norwegian'], ['pl', 'Polish'], ['pt', 'Portuguese'], ['ro', 'Romanian'],
  ['ru', 'Russian'], ['sk', 'Slovak'], ['sl', 'Slovenian'], ['sr', 'Serbian'], ['sv', 'Swedish'],
  ['sw', 'Swahili'], ['ta', 'Tamil'], ['th', 'Thai'], ['tr', 'Turkish'], ['uk', 'Ukrainian'],
  ['ur', 'Urdu'], ['vi', 'Vietnamese'], ['zh', 'Chinese (Simplified)'], ['zh-Hant', 'Chinese (Traditional)'],
];

const NT_LANG_NAME = Object.fromEntries(NT_LANGS);
const ntLangName = (code) => {
  if (!code) return 'Unknown';
  if (NT_LANG_NAME[code]) return NT_LANG_NAME[code];
  const base = String(code).split('-')[0].toLowerCase();
  if (base === 'iw') return 'Hebrew';
  if (base === 'zh') return 'Chinese';
  return NT_LANG_NAME[base] || code.toUpperCase();
};
const ntSameLang = (a, b) => {
  if (!a || !b) return false;
  const n = (c) => String(c).toLowerCase().replace('iw', 'he').split(/[-_]/)[0];
  return n(a) === n(b);
};

const NT_DEFAULTS = {
  enabled: true,
  readLang: (navigator.language || 'en').split('-')[0],
  writeLang: 'en',
  engine: 'auto',          // auto | device | google | deepl
  auto: 'off',             // off | channels | all
  display: 'below',        // below | replace
  autoChannels: [],
  hoverButton: true,
  composer: true,
  liveBar: false,          // translation bar on the message box stays open
  mediaImages: true,       // "Read text" button on images
  mediaVoice: true,        // "Transcribe" button on voice messages and audio files
  imageBy: 'auto',         // auto | local | gemini
  voiceBy: 'auto',         // auto | local | groq | gemini
  speechModel: 'base',     // tiny | base (on this computer)
};
