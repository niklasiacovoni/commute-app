// The colour of a line's badge. Colour is information here: people know the green, red and blue lines.
// Every colour carries white text at 4.5:1 or better (checked in the tests), so some are a shade darker
// than on SL's own signs. A line without a colour of its own (an ordinary bus) gets null: the badge is
// then drawn dark on light, or light on dark, by the app's theme.

const METRO = { blue: '#0a6fb8', red: '#c8102e', green: '#148541' };

const BY_MODE = {
  metro: '#3d3d3a',
  train: '#b5346e', // commuter trains
  tram: '#9a5b12',
  bus: '#b4430a', // an ordinary bus: brick, the blue buses blue
  ship: '#0b6a8f',
  ferry: '#0b6a8f',
};

/** The kind in a word: lines 25 to 29 (Saltsjöbanan, Roslagsbanan) are local trains, not trams. */
export function kindWord(mode, line) {
  const number = parseInt(line, 10);
  if (mode === 'tram') return number >= 25 && number <= 29 ? 'Lokaltåg' : 'Spårvagn';
  if (mode === 'train') return number >= 40 && number <= 49 ? 'Pendeltåg' : 'Tåg';
  return { metro: 'T-bana', bus: 'Buss', ship: 'Båt', ferry: 'Färja' }[mode] || 'Linje';
}

const LOCAL_LINES = {
  7: '#5f6368', // Spårväg City
  12: '#5d6f80', // Nockebybanan
  21: '#7a5a2b', // Lidingöbanan
  25: '#107a84', // Saltsjöbanan
  26: '#107a84',
  27: '#7d4199', // Roslagsbanan
  28: '#7d4199',
  29: '#7d4199',
  30: '#b4540e', // Tvärbanan
  31: '#b4540e',
};

/**
 * @param mode      'metro' | 'train' | 'tram' | 'bus' | 'ship' | 'ferry'
 * @param line      what is written on the badge, e.g. '19' or '474'
 * @param lineName  the operator's long name when there is one, e.g. 'tunnelbanans gröna linje 19', 'blåbuss 474'
 */
export function lineColour(mode, line, lineName = '') {
  const name = lineName.toLowerCase();
  const number = parseInt(line, 10);

  if (mode === 'metro') {
    if (name.includes('gröna') || (number >= 17 && number <= 19)) return METRO.green;
    if (name.includes('röda') || number === 13 || number === 14) return METRO.red;
    if (name.includes('blå') || number === 10 || number === 11) return METRO.blue;
    return BY_MODE.metro;
  }
  if (mode === 'bus') return name.includes('blåbuss') ? METRO.blue : BY_MODE.bus;
  if (mode === 'tram') return LOCAL_LINES[number] || BY_MODE.tram;
  return mode in BY_MODE ? BY_MODE[mode] : '#3d3d3a';
}

export const ALL_LINE_COLOURS = [...new Set([...Object.values(METRO), ...Object.values(BY_MODE), ...Object.values(LOCAL_LINES), '#3d3d3a'])].filter(Boolean);
