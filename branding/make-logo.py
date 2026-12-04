# Builds RMP logo variants from the RRC master SVG (private input) into overlay/.
import xml.etree.ElementTree as ET, json, sys, os
src, out = sys.argv[1], sys.argv[2]
ns='http://www.w3.org/2000/svg'; ET.register_namespace('',ns); ET.register_namespace('xlink','http://www.w3.org/1999/xlink')
tag=json.load(open(os.path.join(os.path.dirname(src),'tag.json')))
raw=open(src).read()
r=ET.fromstring(raw); kids=list(r)
style=ET.tostring(kids[0],encoding='unicode'); stripes_top=ET.tostring(kids[3],encoding='unicode')
stripes_bot=ET.tostring(kids[4],encoding='unicode'); bar=kids[5]
Rpath=list(kids[2])[0].get('d')
dx=-10
def P(X):
    return (f"M{X},182.5h123.6c11.1,0,18.5,5.9,22.3,17.6c0.8,2.1,1.1,4.3,1.1,6.7V230c0,8.4-3.6,15.3-10.7,20.7"
            f"c-3.9,2.4-8.1,3.6-12.6,3.6H{X+33.6}V300.7H{X}Z M{X+33.6},208H{X+113.3}V230.1H{X+33.6}Z")
def M(X):
    return (f"M{X},300.7V182.5H{X+40}L{X+82.5},238L{X+125},182.5H{X+165}V300.7H{X+132}V231L{X+93},281H{X+72}L{X+33},231V300.7Z")
tx=389-tag['w']/2
# Fit the letters and the tagline to the underline bar's width, so letters, tagline and
# bar share one column inside the stripe band (Daniel, 2026-12-04). Measured extents in
# logo units (render + trim): bar 153.3..632.3; letters 142.3..636.5 (y 182.5..300.8);
# tagline 173.5..604.8 (y 316.5..338.5). Uniform scale about each part's centre.
BAR = (153.3, 632.3)
LETTERS = (142.3, 636.5, 182.5, 300.8)
TAGLINE = (173.5, 604.8, 316.5, 338.5)
def fit(box):
    x0, x1, y0, y1 = box
    k = (BAR[1] - BAR[0]) / (x1 - x0)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    tx_, ty_ = (BAR[0] + BAR[1]) / 2 - k * cx, cy - k * cy
    return f'translate({tx_:.2f},{ty_:.2f}) scale({k:.4f})'
def logo(letter_fill, bar_fill):
    bar.set('fill', bar_fill)  # the bar is a <g><polygon>; set fill on the group, not on paths
    b=ET.tostring(bar,encoding='unicode')
    return (f'<svg xmlns="{ns}" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="100 70 550 330">{style}{stripes_top}{stripes_bot}'
            f'<g fill="{letter_fill}" fill-rule="evenodd">'
            f'<g transform="{fit(LETTERS)}"><path transform="translate({dx},0)" d="{Rpath}"/>'
            f'<path d="{M(317.3+dx)}"/><path d="{P(499.3+dx)}"/></g>'
            f'<g transform="{fit(TAGLINE)}"><path transform="translate({tx},338)" d="{tag["d"]}"/></g></g>{b}</svg>')
os.makedirs(out+'/client/public/icons',exist_ok=True)
open(out+'/client/public/logo-light.svg','w').write(logo('#ffffff','#ffffff'))   # for dark backgrounds
open(out+'/client/public/logo-dark.svg','w').write(logo('#070b16','#070b16'))    # for light backgrounds
open(out+'/client/public/text-light.svg','w').write(logo('#ffffff','#ffffff'))
open(out+'/client/public/text-dark.svg','w').write(logo('#070b16','#070b16'))
inner=logo('#ffffff','#ffffff')
icon=(f'<svg xmlns="{ns}" viewBox="0 0 512 512"><rect width="512" height="512" rx="96" fill="#070b16"/>'
      f'<svg x="76" y="148" width="360" height="216" viewBox="100 70 550 330">{inner[inner.index(">")+1:-6]}</svg></svg>')
for n in ('icon.svg','icon-white.svg','icon-dark.svg'):
    open(out+'/client/public/icons/'+n,'w').write(icon)
print('ok')
