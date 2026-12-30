'use strict';
const assert = require('node:assert/strict');
const {chromium,webkit} = require('playwright');
const {board} = require('../tools/board/server.cjs');
const {parseTask} = require('../tools/board/task.cjs');
const {demo} = require('../demo.cjs');

async function mobileReplay(browser) {
  const server = board(demo());
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const page = await browser.newPage({viewport:{width:390,height:844}});
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/#all`);
    await page.waitForSelector('.running .card');
    await page.fill('#search','Connecting the timer');
    assert.equal(await page.locator('.card').count(),1);
    await page.fill('#search','');
    await page.evaluate(()=>{
      window.pickups=[];
      new MutationObserver(records=>{
        for (const change of records) for (const holder of change.addedNodes) {
          const {left,right} = holder.getBoundingClientRect();
          pickups.push([left,right]);
        }
      }).observe(document.querySelector('#flights'),{childList:true});
    });
    await page.click('#speed');
    await page.click('#speed');
    await page.click('#replay');
    await page.waitForFunction(()=>!replaying,null,{timeout:25000});
    const pickups = await page.evaluate(()=>window.pickups);
    assert.ok(pickups.length>=16);
    for (const [left,right] of pickups) assert.ok(left>=0 && right<=390,`offscreen pickup: ${left} to ${right}`);
  } finally {
    await page.close();
    server.close();
  }
}

async function run(engine) {
  const browser = await engine.launch(engine === chromium ? {channel:'chromium'} : {});
  let source = `# QA · Check <img src=x>
Agent: dev · Status: running · Session: ses_mock · tries: 0
## Brief
Goal: Check the page
Why: Regression
Done when: The page loads
Verify: Inspect the page
Files (only these): \`demo.js\`
## Steps
S1. Inspect the example
## Log
## Attempt 1
Revision: first
- [>] next: inspect demo`;
  const server = board(id => ({
    projects:[{id:'a',name:'Demo',state:'running',count:1},{id:'b',name:'Studio',state:'done',count:1}],
    archiveCount:1,
    project:id || 'a',
    usage:id==='all'?{sessions:3,projects:1,total:1.25}:id==='b'?null:{
      total:1.25,calls:2,
      models:[{model:'Example',provider:'local',calls:2,priced:2,cost:1.000125}],
      recent:[{model:'Example',kind:'assistant',cost:.000125,at:123456789}]
    },
    tasks:id==='all'?['Demo','Studio'].map((name,i)=>({
      ...parseTask(source,Date.now()),key:`${i}:fixture`,projectId:i?'b':'a',projectName:name
    })):[{...parseTask(id==='b'?source.replace('Check','Studio'):source,Date.now()),key:'fixture'}],
    gitAvailable:!id || id==='a',
    changes:id && id!=='a'?[]:[{file:'demo.js',status:'M',updated:Date.now()}]
  }));
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const page = await browser.newPage();
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}});
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForSelector('.running .card');
    const choose = async id=>{
      await page.click('#project');
      await page.click(`#option-${id}`);
    };
    const selection = ()=>page.evaluate(()=>document.querySelector('#project').value);
    assert.equal(await page.textContent('.agent .repo'),'Demo');
    await page.click('#project');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'project-search');
    await page.fill('#project-search','unlisted');
    assert.equal(await page.isVisible('#project-empty'),true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'project');
    await page.click('#project');
    await page.click('#task-box');
    assert.equal(await page.getAttribute('#project','aria-expanded'),'false');
    assert.equal(await selection(),'a');
    assert.equal(await page.locator('.card img').count(),0);
    const stages = () => page.evaluate(()=>Array.from(document.querySelectorAll('.lane h2'),h=>h.firstChild.textContent));
    const guide = ['Signal','Intent','Build','Verify','Merge'];
    assert.deepEqual(await stages(),guide);
    assert.equal(await page.locator('.card .ink .case').count(),1);
    assert.equal(await page.evaluate(()=>document.querySelector('#overview').offsetHeight),24);
    assert.equal(await page.textContent('#total-cost'),'$1.25');
    assert.equal(await page.textContent('#last-cost'),'$0.000125');
    assert.equal(await page.textContent('#accepted-count'),'0/1');
    await page.click('#overview summary');
    assert.match(await page.innerText('#cost-detail'),/Example.*\n.*2 calls/);
    assert.match(await page.innerText('#cost-detail'),/Session difference/);
    await page.click('#overview summary');
    await page.click('#theme');
    await page.waitForSelector('html.light');
    await page.click('#theme');
    await page.waitForSelector('html:not(.light)');
    await page.click('.add-ticket');
    await page.fill('.compose input','Local <img src=x>');
    await page.selectOption('.compose select','Bug');
    await page.click('.compose .urgent-toggle');
    await page.click('#replay');
    assert.equal(await page.locator('.compose').count(),0);
    await page.click('#replay');
    assert.equal(await page.locator('.compose input').inputValue(),'Local <img src=x>');
    assert.equal(await page.locator('.compose select').inputValue(),'Bug');
    assert.equal(await page.getAttribute('.urgent-toggle','aria-pressed'),'true');
    await page.click('.compose .submit');
    assert.equal(await page.locator('.draft img').count(),0);
    assert.match(await page.textContent('.draft'),/Urgent · Draft · Bug/);
    assert.equal(await page.textContent('#tasks span'),'1');
    await page.click('.blocked .more');
    assert.match(await page.textContent('#sync'),/Paused/);
    assert.equal(await page.getAttribute('#sync','data-live'),'no');
    await page.click('.actions button:first-child');
    await page.waitForSelector('#sync[data-live=yes]');
    await page.click('.blocked .more');
    await page.click('.actions button:last-child');
    assert.match(await page.evaluate(()=>window.copied),/Signal.*\n.*Local <img src=x>/);
    await page.click('.running .more');
    await page.click('.actions button:last-child');
    assert.match(await page.evaluate(()=>window.copied),/Build.*\n.*QA · Check/);
    await page.click('.draft .edit');
    await page.fill('.compose input','Edited draft');
    await page.click('.compose .submit');
    assert.match(await page.textContent('.draft'),/Edited draft/);
    await page.keyboard.press('Control+k');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'crew-search');
    await page.fill('#crew-search','missing');
    assert.equal(await page.locator('#crew button').count(),0);
    await page.fill('#crew-search','dev');
    assert.equal(await page.locator('#crew button').count(),1);
    await page.click('#collapse');
    assert.equal(await page.getAttribute('#collapse','aria-expanded'),'false');
    await page.click('#project');
    await page.waitForSelector('#option-all');
    await page.keyboard.press('Escape');
    await page.click('#collapse');
    await page.keyboard.press('/');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'search');
    for (const width of [1440,1050,680,390,320]) {
      await page.setViewportSize({width,height:740});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.ok(await page.evaluate(()=>['#overview','#total-cost','#last-cost'].every(s=>{
        const el = document.querySelector(s);
        return el.getBoundingClientRect().right<=innerWidth && el.scrollWidth<=el.clientWidth+1;
      })));
    }
    await page.click('#jump [data-lane="running"]');
    assert.ok(await page.evaluate(()=>document.querySelector('.lane.running').getBoundingClientRect().left<innerWidth));
    await page.click('#focus');
    await page.waitForSelector('dialog[open]');
    assert.match(await page.textContent('#details'),/inspect demo/);
    assert.deepEqual(await page.locator('.loop b').allTextContents(),['Write','Run','Observe','Fix']);
    assert.match(await page.textContent('#details'),/Check the page/);
    assert.equal(await page.locator('.layers>div').count(),7);
    await page.click('.copy-prompt');
    assert.match(await page.evaluate(()=>window.copied),/Project: Demo\n/);
    assert.match(await page.evaluate(()=>window.copied),/Build · Run the inner loop[\s\S]*Acceptance: The page loads[\s\S]*Planned check: Inspect the page/);
    assert.match(await page.textContent('.loop'),/Planned only: Inspect the page/);
    source += '\n- [x] S1 inspected\n## Report\nSTATUS: done\nRevision: first\nAttempt: 1\nResult: Page tested\nVerify: passed\nEvidence: test log';
    await page.waitForFunction(()=>document.querySelector('#meta').textContent.includes('Review'));
    await page.click('.copy-prompt');
    assert.match(await page.evaluate(()=>window.copied),/Verify · Verify the result[\s\S]*Reported checks: passed[\s\S]*Evidence: test log/);
    await page.keyboard.press('Escape');
    await page.click('#pause');
    assert.equal(await page.textContent('#sync'),'Paused');
    source = source.replace('Status: running','Status: done');
    await page.click('#pause');
    await page.waitForSelector('.done .card');
    assert.equal(await page.textContent('#accepted-count'),'1/1');
    await page.click('.done .card');
    assert.match(await page.textContent('#details'),/Completion brief.*Page tested.*passed.*test log/);
    await page.keyboard.press('Escape');
    await page.fill('#search','missing');
    await page.waitForSelector('#content .empty');
    assert.deepEqual(await stages(),guide);
    await page.click('#analytics');
    await page.click('#feed button');
    assert.match(await page.textContent('#details'),/Page tested/);
    await page.keyboard.press('Escape');
    await page.click('#changes');
    await page.waitForSelector('.file');
    assert.match(await page.textContent('#content'),/demo.js/);
    await page.click('#project');
    await page.fill('#project-search','stud');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.empty');
    assert.match(await page.textContent('#content'),/Git unavailable/);
    await page.click('#tasks');
    assert.match(await page.textContent('.card'),/Studio/);
    assert.equal(await page.textContent('.agent .repo'),'Studio');
    assert.equal(await page.textContent('#total-cost'),'—');
    assert.doesNotMatch(await page.textContent('#cost-detail'),/Example/);
    assert.equal(await page.locator('.draft').count(),0);
    for (const speed of ['2×','3×','1×']) {
      await page.click('#speed');
      assert.equal(await page.textContent('#speed'),speed);
    }
    await page.click('#speed');
    assert.equal(await page.textContent('#speed'),'2×');
    await page.click('#replay');
    await page.evaluate(()=>{
      window.firstAvatar=document.querySelector('.card .bot');
      window.firstTicket=firstAvatar.closest('.card');
      window.firstMark=document.querySelector('.mark');
    });
    await page.waitForFunction(()=>firstAvatar.classList.contains('flight'));
    await page.evaluate(()=>{
      document.querySelector('#pause').click();
      window.stoppedAt=replayTimer.currentTime;
      document.querySelector('#speed').click();
    });
    await page.waitForFunction(()=>replayTimer.playState==='paused' && firstAvatar.getAnimations()[0].playbackRate===3);
    assert.ok(await page.evaluate(()=>Math.abs(replayTimer.currentTime-stoppedAt)<50));
    assert.ok(await page.evaluate(()=>{
      const single = firstAvatar.closest('.carry .card')===firstTicket &&
        !!firstAvatar.querySelector('.grip') && document.querySelectorAll('.card').length===1;
      // Hold the next tick while checking the actual first landing.
      firstAvatar.getAnimations()[0].finish();
      return single;
    }));
    await page.waitForFunction(()=>firstAvatar.closest('.planned .card')!==null);
    assert.ok(await page.evaluate(()=>firstTicket===document.querySelector('.planned .card') &&
      firstAvatar===document.querySelector('.planned .card .bot') &&
      firstMark===document.querySelector('.mark')));
    await page.click('#replay');
    await page.click('#replay');
    await page.waitForSelector('.flight');
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.waitForFunction(()=>!document.querySelector('.carry,.ticket-slot,.flight'));
    await page.click('#replay');
    await page.click('#replay');
    await page.click('#pause');
    assert.equal(await page.textContent('#sync'),'Replay paused');
    await page.click('#pause');
    await page.waitForSelector('.running .card');
    assert.equal(await page.textContent('#accepted-count'),'1/1');
    assert.equal(await page.locator('.metrics').isVisible(),false);
    assert.equal(await page.evaluate(()=>document.querySelector('.card').getAnimations({subtree:true}).length),0);
    assert.equal(await page.locator('.running .card .preview').count(),0);
    assert.doesNotMatch(await page.textContent('.running .card'),/Evidence/);
    assert.equal(await page.textContent('#sync'),'Replay');
    await page.waitForSelector('.done .card');
    await page.waitForSelector('#sync[data-live=yes]');
    assert.equal(await selection(),'b');
    assert.equal(await page.locator('.mark').count(),120);
    await choose('a');
    await page.waitForSelector('.draft');
    await choose('all');
    await page.waitForFunction(()=>document.querySelectorAll('.done .card').length===2);
    assert.equal(await page.locator('.draft,.add-ticket').count(),0);
    assert.equal(await page.isVisible('#changes'),false);
    assert.equal(await page.textContent('#count-label'),'Sessions');
    assert.equal(await page.textContent('#call-count'),'3');
    assert.equal(await page.textContent('#accepted-count'),'2/2');
    await page.fill('#search','Studio');
    assert.equal(await page.locator('.card').count(),1);
    await page.click('.card');
    assert.match(await page.textContent('#meta'),/Studio · QA/);
    await page.click('.copy-prompt');
    assert.match(await page.evaluate(()=>window.copied),/Project: Studio/);
    await page.click('.open-project');
    await page.waitForSelector('.card strong:has-text("Studio")');
    assert.equal(await selection(),'b');
    assert.equal(await page.isVisible('#changes'),true);
    await page.goto(`http://127.0.0.1:${server.address().port}/#all`);
    await page.reload();
    await page.waitForFunction(()=>document.querySelectorAll('.done .card').length===2);
    assert.equal(await selection(),'all');
    await choose('archive');
    await page.waitForSelector('.archive .card');
    assert.equal(await page.isVisible('#changes'),false);
    assert.equal(await page.isVisible('#replay'),false);
    await page.click('#project');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    // A browser reload clears drafts; switching projects alone must preserve them.
    await page.waitForSelector('.add-ticket');
    assert.equal(await page.locator('.draft').count(),0);
    await page.click('.add-ticket');
    await page.fill('.compose input','Remove me');
    await page.click('.compose .submit');
    await page.click('.draft .dismiss');
    assert.equal(await page.locator('.draft').count(),0);
    assert.deepEqual(errors,[]);
    await mobileReplay(browser);
    console.log(`${engine.name()}: board, drafts, Markdown, themes, replay, activity, changes and 5 sizes passed`);
  } finally {
    server.close();
    await browser.close();
  }
}
run(chromium).then(()=>run(webkit)).catch(e=>{ console.error(e); process.exitCode=1; });
