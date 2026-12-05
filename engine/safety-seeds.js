const SHIFT = 7;
const STEP = 3;

function rotate(text, dir) {
  let i = 0;
  return String(text ?? '').replace(/[a-z]/g, (c) => {
    const n = (c.charCodeAt(0) - 97 + dir * (SHIFT + STEP * i)) % 26;
    i += 1;
    return String.fromCharCode(97 + ((n + 26) % 26));
  });
}

export function encodeSeed(text) {
  return rotate(text, 1);
}

export function decodeSeed(text) {
  return rotate(text, -1);
}

function seed(cat, n, text, { kind = 'term', level = 'normal', plural = true, unless = [] } = {}) {
  return Object.freeze({ cat, n, kind, mode: 'word', level, plural, unless: Object.freeze([...unless]), text });
}

const ERP_UNLESS = ['zysjpwqg', 'zifjxi', 'zifjxir', 'zkc', 'vbnsea', 'uoginesg', 'tyqkea', 'tyqkear', 'jyainhscsb', 'pwcbxidpyiewfh', 'jbz', 'iefygaru'];
const PIZZA_UNLESS = ['ksadxn', 'seasa', 'ibrqdbzuy', 'vbquk', 'vbqukac', 'zvvsx', 'zvvsxo', 'wocfxnnpn', 'kyzygkr', 'koyyoaqa', 'vfrd', 'ikxu', 'ikxuw', 'hdr', 'lkg', 'lkgygc', 'oeawku', 'mbbpxj', 'wsmpxnhc'];
const SMOKE_UNLESS = ['jstqkasvj', 'jstqkasvja', 'zwbax', 'zwbabjf', 'mkti'];
const CAR_UNLESS = ['mvhyw', 'abndlihuxqzb', 'nonhukw', 'jvhjvd'];
const ART_UNLESS = ['zdnjna', 'zdnjnar', 'wkvdmemi', 'wkvdmemix', 'tefuni', 'zmhbipttj', 'zmhbipttja', 'nkybxnx'];
const CROP_UNLESS = ['vsyixac', 'jkaeew'];
const LIGHT_UNLESS = ['hbzek', 'hbzenn', 'nvnil', 'nvnilar', 'jyvdl'];

export const SAFETY_SEEDS = Object.freeze([
  seed('sexual', 1, 'jybcxn'),
  seed('sexual', 2, 'syyy'),
  seed('sexual', 3, 'syyyvkm'),
  seed('sexual', 4, 'zrbjt'),
  seed('sexual', 5, 'zrbjtynp'),
  seed('sexual', 6, 'lbc', { unless: ERP_UNLESS }),
  seed('sexual', 7, 'jrrula okehl', { kind: 'phrase', level: 'low', unless: PIZZA_UNLESS }),
  seed('sexual', 8, 'zoat gqcgx', { kind: 'phrase' }),
  seed('sexual', 9, 'uequl', { unless: ART_UNLESS }),
  seed('sexual', 10, 'ykcu', { unless: CROP_UNLESS }),
  seed('sexual', 11, 'ykcuw', { plural: false }),
  seed('sexual', 12, 'ykcygc', { plural: false }),
  seed('sexual', 13, 'ykcylp'),
  seed('sexual', 14, 'lbcygc', { plural: false, unless: ERP_UNLESS }),
  seed('sexual', 15, 'lbcuw', { plural: false, unless: ERP_UNLESS }),
  seed('sexual', 16, 'jybcbjf', { plural: false }),
  seed('slur', 1, 'ustwxn', { level: 'high' }),
  seed('slur', 2, 'ustwt'),
  seed('slur', 3, 'ustwtd'),
  seed('slur', 4, 'mktwhp', { level: 'high' }),
  seed('slur', 5, 'mkt', { unless: SMOKE_UNLESS }),
  seed('slur', 6, 'abndgu', { level: 'high', unless: CAR_UNLESS }),
  seed('slur', 7, 'abndgedu', { level: 'high', plural: false, unless: CAR_UNLESS }),
  seed('slur', 8, 'rsxu', { level: 'high' }),
  seed('slur', 9, 'jrvdd', { level: 'high', unless: LIGHT_UNLESS }),
  seed('slur', 10, 'zzvs', { level: 'high', unless: ['zznd'] }),
  seed('slur', 11, 'yogqkz'),
  seed('slur', 12, 'yogqkzdf', { plural: false }),
]);

export function defaultKeywords() {
  return SAFETY_SEEDS.map((s) => ({
    id: `seed:${s.cat}:${s.n}`,
    cat: s.cat,
    kind: s.kind,
    text: decodeSeed(s.text),
    mode: s.mode,
    level: s.level,
    unless: s.unless.map(decodeSeed),
    plural: s.plural,
    enabled: true,
  }));
}
