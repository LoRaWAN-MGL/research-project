import csv, sys
import xml.etree.ElementTree as ET
from datetime import datetime
src, dst = sys.argv[1:3]
K='{http://www.opengis.net/kml/2.2}'; G='{http://www.google.com/kml/ext/2.2}'
t = ET.parse(src).getroot().find(f'.//{G}Track')
when = [e.text.strip() for e in t.findall(f'{K}when')]
coord = [e.text.split() for e in t.findall(f'{G}coord')]
assert len(when)==len(coord), (len(when),len(coord))
with open(dst,'w',newline='',encoding='utf-8') as f:
    w=csv.writer(f); w.writerow(['timestamp_utc','latitude','longitude','altitude_m'])
    for a,(lon,lat,alt) in zip(when,coord): w.writerow([a,lat,lon,alt])
ts=[datetime.fromisoformat(x.replace('Z','+00:00')) for x in when]
alts=[int(c[2]) for c in coord]
gaps=[((b-a).total_seconds(),a) for a,b in zip(ts,ts[1:])]
print(len(when),'rows',when[0],when[-1])
print('max alt',max(alts),when[alts.index(max(alts))],'first',alts[0],'last',alts[-1])
print('non-monotonic time',sum(g[0]<=0 for g in gaps),'largest gaps',sorted(gaps,reverse=True,key=lambda g:g[0])[:3])
