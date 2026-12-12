"""Check the packaged route picker, loading state and dialogs at phone and TV sizes."""
import argparse
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect
from browser_flow import asset, encode, account

def run(binary):
    with sync_playwright() as w:
        browser = w.chromium.launch(executable_path=binary, args=['--no-sandbox'])
        for width, height, tv in [(360,640,False),(432,860,False),(960,540,True),(1280,720,True)]:
            ctx=browser.new_context(viewport={'width':width,'height':height})
            ctx.add_init_script("""window.netState={stage:'loading',nodes:[],selected:'',groups:[],group:'🔰国外流量'};
              window.commands=[];window.prompt=function(k,v){if(k==='bluelayer-status')return JSON.stringify({state:netState});
              if(k==='bluelayer-network')commands.push(JSON.parse(v).cmd);return '';};""")
            page=ctx.new_page()
            data=account('demo@example.test','1',1)
            data['pc_sub']='https://example.test/test'
            def serve(route):
                path=urlparse(route.request.url).path
                if path.startswith('/ui/'):
                    f=asset(path[4:], 'tv' if tv else 'phone')
                    return route.fulfill(path=str(f))
                if path=='/v1/userinfo':
                    return route.fulfill(body=encode({'code':200,'data':data}))
                raise AssertionError(path)
            ctx.route('**/*',serve)
            page.goto('https://example.test/ui/'+('tv.html' if tv else 'index.html'))
            expect(page.locator('#dashboard')).to_be_visible()
            if not tv:
                expect(page.locator('.stationBadge .waitRing').first).to_be_visible()
                page.locator('#nav [data-action=routes]').click()
            rows=page.locator('.allRouteRows')
            expect(rows.locator('.routeSkeleton i')).to_have_count(3)
            assert rows.locator('.routeSkeleton i').first.evaluate("(b)=>getComputedStyle(b,':after').animationName")=='routeShimmer'
            expect(rows.locator('button')).to_have_count(0)
            nodes=['DE/德国 01 - AI/Media','法国巴黎 02','🇭🇰 HK/香港 01','专线 04']
            page.evaluate("""n=>{Object.assign(netState,{stage:'ready',nodes:n,selected:n[0]})}""",nodes)
            expect(rows.locator('.netRow')).to_have_count(4)
            expect(rows.locator('.worldMark')).to_have_count(1)
            expect(rows.locator('.netRow[aria-pressed=true]')).to_have_count(1)
            assert rows.locator('img').evaluate_all("imgs=>imgs.map(x=>x.getAttribute('src'))")==['flags/de.png','flags/fr.png','flags/hk.png']
            assert rows.locator('.netRow b').nth(2).inner_text()=='HK/香港 01'
            page.wait_for_function("Array.from(document.querySelectorAll('.rowFlag img')).every(x=>x.complete&&x.naturalWidth)")
            center="""b=>{const t=document.createRange();t.selectNodeContents(b);const r=t.getBoundingClientRect(),s=b.getBoundingClientRect();return Math.abs(r.left+r.right-s.left-s.right)<6&&Math.abs(r.top+r.bottom-s.top-s.bottom)<10}"""
            if tv:
                for b in page.locator('.tvModes button').all(): assert b.evaluate(center)
                b=rows.locator('.netRow').first
                b.focus()
                assert b.evaluate("b=>getComputedStyle(b).outlineStyle==='none'&&getComputedStyle(b).boxShadow.indexOf('inset')>=0")
                assert page.evaluate("netUI.remote(40);document.activeElement===document.querySelectorAll('.netRow')[1]")
                page.evaluate("""Object.assign(netState,{stage:'connected',checking:true,latencyDone:1,latencyTotal:2,
                    delays:{[netState.selected]:53},geo:{ip:'2001:db8:3333:4444:5555:6666:7777:8888',city:'Kawasaki',code:'JP',lat:35.53,lon:139.7},
                    catalogState:'catalog',catalogRegion:'KR'})""")
                expect(page.locator('#tvCatalogRegion')).to_contain_text('韩国 (KR)')
                expect(page.locator('#tvPlace')).to_have_text('日本 · Kawasaki')
                expect(page.locator('#tvExitFlag img')).to_have_attribute('src','flags/jp.png')
                expect(page.locator('#tvIp')).to_contain_text('2001:db8:')
                expect(page.locator('#tvPing')).to_have_text('测速 1/2')
                assert page.evaluate("document.activeElement===document.querySelectorAll('.netRow')[1]")
                assert page.evaluate("""()=>{const panel=document.querySelector('.tvConnection').getBoundingClientRect(),
                    exit=document.querySelector('#tvExit').getBoundingClientRect(),line=document.querySelector('.tvCurrent').getBoundingClientRect(),
                    power=document.querySelector('.tvPower').getBoundingClientRect();
                    return exit.bottom<=line.top+1&&power.bottom<panel.bottom&&exit.right<=panel.right}""")
                page.evaluate("netState.checking=false")
                expect(page.locator('#tvPing')).to_have_text('测速')
                page.locator('#tvPing').focus()
                assert page.evaluate("netUI.remote(13);commands.indexOf('ping')>=0")
                page.evaluate("Object.assign(netState,{stage:'ready',geo:{},catalogState:'',catalogRegion:''})")
                expect(page.locator('#tvExit')).to_be_hidden()
            else:
                page.locator('#nav [data-action=home]').click()
                page.locator('[data-action=exit-map]').click()
                close=page.locator('.sheetClose');expect(close).to_be_visible()
                assert close.evaluate("""b=>{const a=getComputedStyle(b,':before');return b.offsetWidth>=44&&b.offsetHeight>=44&&Math.abs(parseFloat(a.left)-b.clientWidth/2)<1&&Math.abs(parseFloat(a.top)-b.clientHeight/2)<1}""")
                close.click()
                page.locator('#nav [data-action=wallet]').click()
            page.locator(('#dashboard ' if tv else '#wallet ')+'[data-action=logout]').click()
            for sel in ['#confirm','#later']: assert page.locator(sel).evaluate(center),(width,sel)
            page.locator('#later').click()
            expect(page.locator('#overlay')).to_be_hidden()
            print(width,height,'TV' if tv else 'phone','passed',flush=True)
            ctx.close()
        browser.close()
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--chrome')
    run(parser.parse_args().chrome)
