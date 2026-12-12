# Cost model for three AI actions. Cents throughout.
M = {  # $/M tokens in, out (OpenRouter live list Dec 12, 2026); search $/search (native)
 "Sonnet 5.5": (2.0, 10.0, 0.01),
 "Hydrogen":   (1.5, 7.5, 0.014),
 "Haiku 5.5":  (0.10, 0.50, 0.01),
 "Opus 5.5":   (4.0, 20.0, 0.01),
}
def call(m, tin, tout, mult=1.0):
    i,o,_ = M[m]; return (tin*i + tout*o)/1e6*100*mult
def search(m, n, mult=1.0):
    return n*M[m][2]*100   # search fee not scaled by token price rise

FR=800  # measured framing tokens of a check request (Claude rows: 991 in for 846 chars)
# Per-source check: (text tokens, output tokens)
CHK_T=(5000,250)   # typical: 20k chars of text, output measured 150-355
CHK_W=(15000,4000) # worst at code caps: 60 KB text, 4,000-token output cap
CHK_W2=(15000,1000) # worst with a 1,000-token output cap
def check(m, n, per, mult=1.0):
    return n*call(m, FR+per[0], per[1], mult)

def wording(m, case, research=True, mult=1.0):
    if case=="typ": own=3; new=2; srch=2; out=600; cites=1; ctx=1000
    else:           own=10; new=3; srch=3; out=4000; cites=3; ctx=2000
    c=0
    if research:  # search call: results accumulate in context: base + 3000/search cumulative
        tin=sum(1500+3000*k for k in range(1,srch+1)); c+=call(m,tin, 300 if case=="typ" else 4000, mult)+search(m,srch)
    pages = own + (new if research else 0)
    c+=call(m, 1000+ctx+pages*5000, out, mult)
    if research: c+=check(m, cites, CHK_T if case=="typ" else CHK_W2, mult)
    return c

def argument(m, case, mult=1.0):
    if case=="typ": srch=3; pages=4; out=800; cites=2; sideargs=1500
    else:           srch=5; pages=6; out=4000; cites=3; sideargs=4000
    tin=sum(1500+3000*k for k in range(1,srch+1))
    c=call(m,tin, 300 if case=="typ" else 4000, mult)+search(m,srch)
    c+=call(m, 1500+sideargs+pages*5000, out, mult)
    c+=check(m, cites, CHK_T if case=="typ" else CHK_W2, mult)
    return c

if __name__=="__main__":
    print("per-source check typ / worst(4000 out) / worst(1000 out)")
    for m in M: print(f"  {m:11s} {check(m,1,CHK_T):6.2f} {check(m,1,CHK_W):6.2f} {check(m,1,CHK_W2):6.2f}")
    print("check typ(2 src) / worst 5 src@4000 / worst 5@1000 / worst 10@1000")
    for m in M: print(f"  {m:11s} {check(m,2,CHK_T):6.2f} {check(m,5,CHK_W):6.2f} {check(m,5,CHK_W2):6.2f} {check(m,10,CHK_W2):6.2f}")
    print("wording no research typ/worst ; with research typ/worst")
    for m in M: print(f"  {m:11s} {wording(m,'typ',False):6.2f} {wording(m,'w',False):6.2f} ; {wording(m,'typ'):6.2f} {wording(m,'w'):6.2f}")
    print("argument typ/worst")
    for m in M: print(f"  {m:11s} {argument(m,'typ'):6.2f} {argument(m,'w'):6.2f}")
    # packs
    packs=[(1000,90),(2500,235),(5000,495)]
    for c,n in packs:
        fee=c*0.029+30; net=(c-fee-0.02*c)/n
        print(f"pack ${c/100:.0f}/{n}: list {c/n:.2f}c stripe {fee:.1f}c ({fee/c*100:.1f}%) net/credit {net:.3f}c")
