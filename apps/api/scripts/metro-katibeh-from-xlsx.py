"""The katibeh spreadsheet → the import file (metro-katibeh/1) for `hivamis import-metro-katibeh` (ADR-160).

    python3 apps/api/scripts/metro-katibeh-from-xlsx.py «کتیبه جدید اصلی همشهری.xlsx» metro-katibeh.json

Reads the line sheets (خط 1…7 and فرودگاه): a heading row names a train, then one row per katibeh
(wagon, orientation, size, size code, katibeh code, current brand); the «تعداد کتیبه…» row closes a train.
«معشوری», when present, is the owner's word for the katibehs it lists (ADR-161): its state wins over the line
sheet's — a brand there is the katibeh's current client (booked by metro-bookings-from-xlsx.py), «فرهنگی» is
cultural content, 0 is free. Stops on a katibeh code that does not belong to its train and wagon. Needs openpyxl.
"""
import json, re, os, sys, datetime as dt
from collections import Counter
from openpyxl import load_workbook
P=sys.argv[1]
def g2j(gy, gm, gd):
    g_d_m=[0,31,59,90,120,151,181,212,243,273,304,334]; gy2=gy+1 if gm>2 else gy
    days=355666+365*gy+(gy2+3)//4-(gy2+99)//100+(gy2+399)//400+gd+g_d_m[gm-1]
    jy=-1595+33*(days//12053); days%=12053; jy+=4*(days//1461); days%=1461
    if days>365: jy+=(days-1)//365; days=(days-1)%365
    jm=1+days//31 if days<186 else 7+(days-186)//30; jd=1+(days%31 if days<186 else (days-186)%30)
    return jy,jm,jd
fa=str.maketrans('0123456789.','۰۱۲۳۴۵۶۷۸۹٫')
mt=dt.datetime.fromtimestamp(os.path.getmtime(P)); jy,jm,jd=g2j(mt.year,mt.month,mt.day)
when=f'{jy}/{jm:02d}/{jd:02d}'.translate(fa)
wb=load_workbook(P, read_only=True, data_only=True)
SHEETS={'خط 1':1,'خط 2':2,'خط 3':3,'خط 4':4,'فرودگاه':1,'خط 6':6,'خط 7':7}
# the commercial-brand sheet
other={}; cur=None
for r in list(wb['معشوری'].iter_rows(values_only=True))[1:]:
    if r[0] and 'تعداد' in str(r[0]): continue
    if isinstance(r[0],int) and r[5]: other[str(r[5])]='' if r[8] in (None,0,'0') else str(r[8]).strip()
TAG_NOTE={'پرگار':'نوع قطار در فایل: پرگار','بدون فریم':'کتیبه‌های این قطار بدون فریم‌اند','فاقد لیبل فرهنگی':'در فایل: فاقد لیبل فرهنگی'}
trains=[]; fixes=[]
for sh,line in SHEETS.items():
    t=None
    for i,r in enumerate(wb[sh].iter_rows(values_only=True), start=1):
        r=list(r)+[None]*12
        if i==1: continue
        a=r[0]
        if a is not None and 'تعداد کتیبه' in str(a): t=None; continue
        if a not in (None,'') and all(v in (None,'') for v in r[1:7]):
            s=str(a).strip(); m=re.search(r'([A-Za-z]{2})\s*-?\s*(\d{3})', s)
            if m: code=m.group(1).upper()+m.group(2); tag=s.replace(m.group(0),'').strip(' -')
            else:
                code='AC'+re.sub(r'\D','',s); tag=''
                fixes.append(f'{sh}: سرآغاز «{s}» بی پیشوند بود؛ با کدهای کتیبه و اندازه‌ها «{code}» گرفته شد')
            if m and m.group(1)!=m.group(1).upper(): fixes.append(f'{sh}: «{s}» به «{code}» یکدست شد')
            notes=[]
            active=True
            if sh=='فرودگاه': notes.append('شاخهٔ فرودگاه امام خمینی')
            if 'ممنوع' in tag: active=False; notes.append('در فایل: ممنوع — خارج از قرارداد')
            elif tag: notes.append(TAG_NOTE.get(tag, f'در فایل: {tag}'))
            t={'line':line,'code':code,'notes':' — '.join(notes),'isActive':active,'wagons':{}}; trains.append(t); continue
        if all(v in (None,'') for v in r[:7]): continue
        w,typ,dims,dcode,kcode,brand=r[1],str(r[2]).strip(),str(r[3]).strip(),r[4],str(r[5]),str(r[6]).strip() if r[6] is not None else ''
        assert re.fullmatch(rf"{t['code'][2:]}{w}\d\d", kcode), (sh,i,t['code'],kcode)
        status={'خالی':'FREE','0':'FREE','فرهنگی':'CULTURAL','از رده خارج':'RETIRED'}[brand]
        said=other.get(kcode)
        if said is not None and status!='RETIRED':
            status='CULTURAL' if said=='فرهنگی' else 'FREE'
        wd,ht=dims.split('*')
        label=f'{kcode} — {typ} {wd}×{ht} سانتی‌متر (کد ابعاد {dcode})'
        n=[]
        if status=='CULTURAL': n.append(f'محتوای فرهنگی (طبق فایل {when})')
        if status=='RETIRED': n.append(f'از رده خارج (طبق فایل {when})')
        if said and said!='فرهنگی': n.append(f'برند فعلی طبق برگهٔ «معشوری»: {said}')
        t['wagons'].setdefault(w,[]).append({'code':kcode,'label':label,'notes':' — '.join(n),'isActive':status!='RETIRED','status':status})
out={'format':'metro-katibeh/1','source':os.path.basename(P),'sourceDate':when,
     'trains':[{**t,'wagons':[{'number':k,'spaces':v} for k,v in sorted(t['wagons'].items())]} for t in trains]}
json.dump(out, open(sys.argv[2],'w'), ensure_ascii=False, indent=0)
sp=[s for t in out['trains'] for w in t['wagons'] for s in w['spaces']]
print(len(out['trains']),'trains', sum(len(t['wagons']) for t in out['trains']),'wagons', len(sp),'katibeh', Counter(s['status'] for s in sp), 'brands', sum('معشوری' in s['notes'] for s in sp))
print('\n'.join(fixes)); print('inactive trains', [t['code'] for t in out['trains'] if not t['isActive']]); print(sp[0]['label'],'|',sp[0]['notes'])
