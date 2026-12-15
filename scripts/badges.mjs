// Draws the four badges shown at the bottom of README.md and README.ko.md.
// Run `node scripts/badges.mjs` (or let the badges workflow run it) after
// version, license or engines.orca changes in orca-plugin.json.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'orca-plugin.json'), 'utf8'))

// Solid pill in the cover color: Speak to Me.
const THEME = {
  fill: '#f0c018',
  label: '#5a4700',
  value: '#1a1400',
  dot: '#1a1400',
  dotOpacity: 0.7,
}
const OUT = 'docs/badges'
const PLATFORMS = 'Windows | macOS | Linux'
const FONT = "ui-sans-serif, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"

// Segoe UI advance widths (px) at the two text sizes below. They only size the
// boxes; textLength fixes each text to its box so the layout is exact in any font.
const LABEL_W = {"0":6.38,"1":4.63,"2":6.38,"3":6.38,"4":6.63,"5":6.38,"6":6.42,"7":6.17,"8":6.38,"9":6.42,"a":6,"b":6.93,"c":5.41,"d":6.93,"e":6.11,"f":3.96,"g":6.93,"h":6.69,"i":3,"j":3,"k":6.04,"l":3,"m":10.19,"n":6.71,"o":6.87,"p":6.93,"q":6.93,"r":4.26,"s":4.96,"t":4.16,"u":6.71,"v":5.83,"w":8.7,"x":5.76,"y":5.85,"z":5.34,"A":7.72,"B":6.95,"C":7.14,"D":8.25,"E":5.95,"F":5.78,"G":8.02,"H":8.46,"I":3.35,"J":4.56,"K":7.02,"L":5.62,"M":10.63,"N":8.82,"O":8.69,"P":6.72,"Q":8.69,"R":7.16,"S":6.26,"T":6.35,"U":8.09,"V":7.38,"W":11.11,"X":7.12,"Y":6.64,"Z":6.75," ":3.16,".":2.77,"|":3.2,"-":4.62,"=":7.98,">":7.98,"<":7.98,"/":4.76}
const VALUE_W = {"0":7.19,"1":7.19,"2":7.19,"3":7.19,"4":7.19,"5":7.19,"6":7.19,"7":7.19,"8":7.19,"9":7.19,"a":6.73,"b":7.75,"c":6,"d":7.74,"e":6.76,"f":4.79,"g":7.74,"h":7.53,"i":3.55,"j":3.55,"k":6.99,"l":3.55,"m":11.45,"n":7.56,"o":7.64,"p":7.75,"q":7.74,"r":4.97,"s":5.5,"t":4.86,"u":7.56,"v":6.77,"w":9.97,"x":6.9,"y":6.73,"z":5.99,"A":8.79,"B":8.01,"C":7.8,"D":9.22,"E":6.65,"F":6.5,"G":8.89,"H":9.58,"I":3.96,"J":5.57,"K":8.11,"L":6.39,"M":11.96,"N":9.88,"O":9.48,"P":7.68,"Q":9.48,"R":8.16,"S":7.01,"T":7.32,"U":9.04,"V":8.34,"W":12.56,"X":8.19,"Y":7.59,"Z":7.59," ":3.45,".":3.39,"|":4.08,"-":5.05,"=":8.84,">":8.84,"<":8.84,"/":5.54}
const textWidth = (table, text) => [...text].reduce((sum, ch) => sum + (table[ch] ?? 7), 0)
const boxWidth = (table, text) => Math.ceil(textWidth(table, text) * 1.05 + 1.5)

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// Symmetric layout: 11px padding on both sides, 6px between dot, label and value.
function badge(label, value) {
  const lw = boxWidth(LABEL_W, label)
  const vw = boxWidth(VALUE_W, value)
  const dotLeft = 11
  const dotR = 3.2
  const labelStart = dotLeft + dotR * 2 + 6
  const valueStart = labelStart + lw + 6
  const w = Math.round(valueStart + vw + 11)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="28" viewBox="0 0 ${w} 28" role="img" aria-label="${esc(label)}: ${esc(value)}">
<rect width="${w}" height="28" rx="14" fill="${THEME.fill}"/>
<circle cx="${dotLeft + dotR}" cy="14" r="${dotR}" fill="${THEME.dot}" fill-opacity="${THEME.dotOpacity}"/>
<g font-family="${FONT}" text-anchor="middle">
<text x="${labelStart + lw / 2}" y="18.2" font-size="11.5" font-weight="500" fill="${THEME.label}" textLength="${lw}" lengthAdjust="spacingAndGlyphs">${esc(label)}</text>
<text x="${valueStart + vw / 2}" y="18.2" font-size="12.5" font-weight="700" fill="${THEME.value}" textLength="${vw}" lengthAdjust="spacingAndGlyphs">${esc(value)}</text>
</g>
</svg>
`
}

const badges = {
  'release.svg': badge('release', `v${manifest.version}`),
  'license.svg': badge('license', manifest.license || 'MIT'),
  'orca.svg': badge('orca', String(manifest.engines?.orca ?? '').replace(/^>=\s*/, '>= ')),
  'platforms.svg': badge('platforms', PLATFORMS),
}

mkdirSync(join(root, OUT), { recursive: true })
for (const [name, svg] of Object.entries(badges)) {
  writeFileSync(join(root, OUT, name), svg)
  console.log(`wrote ${OUT}/${name}`)
}
