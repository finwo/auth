export function formatTime(value: number | null | undefined) {
  if (!value) return 'Unknown';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

const UA_BROWSERS: [RegExp, string][] = [
  [/Edg(e|iOS)?\//, 'Edge'],
  [/Firefox\//, 'Firefox'],
  [/Chrome\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];

const UA_SYSTEMS: [RegExp, string][] = [
  [/Windows/, 'Windows'],
  [/iPhone|iPad|iOS/, 'iOS'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/Android/, 'Android'],
  [/Linux/, 'Linux'],
];

export function describeUserAgent(ua: string | null | undefined) {
  if (!ua) return 'Unknown device';
  const browser = UA_BROWSERS.find(([re]) => re.test(ua))?.[1];
  const system = UA_SYSTEMS.find(([re]) => re.test(ua))?.[1];
  if (browser && system) return `${browser} on ${system}`;
  return browser || system || 'Unknown device';
}

export function scopeLabel(type: string) {
  if (type === 'global') return 'Canonical session';
  if (type === 'realm') return 'Realm session';
  if (type === 'client') return 'Client session';
  return type;
}
