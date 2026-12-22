"""The «معشوری» sheet's brands → bookings (format metro-bookings/1) for `hivamis import-metro-bookings` (ADR-161).

    python3 apps/api/scripts/metro-bookings-from-xlsx.py «کتیبه جدید اصلی همشهری.xlsx» 2026-12-22 2027-01-20 metro-bookings.json

One booking per brand, holding every katibeh the sheet gives it. The sheet has no dates: the two given here
are written on each booking as provisional. «فرهنگی-X» books X and says so. Needs openpyxl.
"""
import json, sys
from collections import defaultdict
from openpyxl import load_workbook

P, START, END, OUT = sys.argv[1:5]
ws = load_workbook(P, read_only=True, data_only=True)['معشوری']
brands = defaultdict(list); said = defaultdict(lambda: defaultdict(int))
for r in list(ws.iter_rows(values_only=True))[1:]:
    if not isinstance(r[0], int) or not r[5] or r[8] in (None, 0, '0'): continue
    v = str(r[8]).strip()
    if v == 'فرهنگی': continue
    name = v.split('-', 1)[1].strip() if v.startswith('فرهنگی-') else v
    brands[name].append(str(r[5])); said[name][v] += 1
out = {'format': 'metro-bookings/1', 'source': 'برگهٔ «معشوری»', 'bookings': []}
for name, codes in sorted(brands.items(), key=lambda kv: -len(kv[1])):
    note = 'از برگهٔ «معشوری» فایل کتیبه‌ها. تاریخ‌ها موقت‌اند و باید با قرارداد برابر شوند.'
    for o, n in sorted(said[name].items()):
        if o != name: note += f' برای {n} کتیبه در برگه «{o}» نوشته شده بود.'
    out['bookings'].append({'clientName': name, 'title': f'کتیبهٔ مترو — {name}', 'startDate': START, 'endDate': END,
                            'state': 'CONFIRMED', 'notes': note, 'codes': sorted(codes)})
json.dump(out, open(OUT, 'w'), ensure_ascii=False, indent=1)
print(len(out['bookings']), 'bookings', sum(len(b['codes']) for b in out['bookings']), 'katibeh')
