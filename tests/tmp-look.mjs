import { chromium } from "playwright";
const b = await chromium.launch({ channel: "chromium", args: ["--use-angle=metal","--enable-gpu","--ignore-gpu-blocklist"] });
const S="/private/tmp/claude-501/s/533070968365/scratchpad/look-";
const ph={hasTouch:true,isMobile:true};
await Promise.all([["desk",{viewport:{width:1440,height:900}}],["phone",{viewport:{width:390,height:844},...ph}],["side",{viewport:{width:844,height:390},...ph}],["small",{viewport:{width:320,height:568},...ph}]].map(async([n,o])=>{
  const p=await b.newPage(o); p.setDefaultTimeout(8000);
  p.on("pageerror",e=>console.log(n,e.message)); p.on("console",m=>m.type()==="error"&&console.log(n,m.text().slice(0,300)));
  await p.goto("http://localhost:5199/?shot&t=12:00&q=low"); await p.waitForFunction(()=>window.__metro?.stats.ready);
  const s=(k)=>p.waitForTimeout(500).then(()=>p.screenshot({path:S+n+"-"+k+".png"}));
  await p.click("#filters"); await s("filters");
  await p.click('[data-tab="ticket"]:visible'); await s("ask");
  await p.selectOption("#from","chennai-international-airport"); await p.selectOption("#to","poonamallee-bypass"); await p.click('#trip [type="submit"]'); await s("ticket");
  await p.evaluate(()=>document.querySelector("#ticket").scrollTop=9999); await s("ticket2");
}));
await b.close();
