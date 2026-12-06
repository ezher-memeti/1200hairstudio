// Production browser integration with an entirely synthetic local Auth API.
// Build with NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:3099 and a synthetic key.
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');
const engines = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
const engine = engines[process.env.RECOVERY_BROWSER || 'chromium'];
const root = require('node:path').resolve(__dirname,'..');
const buildDir = process.env.RECOVERY_BUILD_DIR;
assert(buildDir, 'RECOVERY_BUILD_DIR must point to an isolated synthetic-config production build');
const development=process.env.RECOVERY_DEVELOPMENT==='1';
const origin='http://127.0.0.1:3059';
const redirectOrigin=development?origin:'https://1200hairstudio.ch';
const user={id:'00000000-0000-4000-8000-000000000123',aud:'authenticated',role:'authenticated',email:'synthetic@example.invalid',email_confirmed_at:new Date().toISOString(),app_metadata:{provider:'email',providers:['email']},user_metadata:{},created_at:new Date().toISOString()};
const jwt=()=>[ {alg:'HS256',typ:'JWT'}, {sub:user.id,aud:'authenticated',role:'authenticated',exp:Math.floor(Date.now()/1000)+3600,iat:Math.floor(Date.now()/1000)} ].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.')+'.c3ludGhldGlj';
const requests=[];
let recovery, signupRedirect, apiError, updates=0, exchanges=0, recoverRequests=0, accountExists=false, passwordLogins=0, mockPassword='InitialSyntheticPassword123!';
const api=http.createServer(async(req,res)=>{
 try {
  const url=new URL(req.url,'http://127.0.0.1:3099');
  res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Access-Control-Allow-Headers',req.headers['access-control-request-headers']||'authorization,apikey,x-client-info,content-type,x-supabase-api-version');res.setHeader('Access-Control-Allow-Methods','GET,POST,PUT,OPTIONS');res.setHeader('Content-Type','application/json');
  if(req.method==='OPTIONS'){res.end('{}');return;}
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):{};
  requests.push({path:url.pathname,method:req.method});
  if(url.pathname==='/rest/v1/rpc/consume_auth_form_budget'){res.end('0');return;}
  if(url.pathname==='/rest/v1/rpc/auth_form_account_exists'){res.end(JSON.stringify(accountExists&&body.p_email===user.email));return;}
  if(url.pathname==='/auth/v1/signup'){
    accountExists=true;
    signupRedirect=url.searchParams.get('redirect_to');
    assert.equal(body.data.preferred_locale,signupRedirect.includes('/en/')?'en':'de');
    assert.equal(body.code_challenge_method,'s256');
    res.end(JSON.stringify(user));return;
  }
  if(url.pathname==='/auth/v1/recover'){
    recoverRequests++;recovery={redirect:url.searchParams.get('redirect_to'),challenge:body.code_challenge};
    assert.equal(body.code_challenge_method,'s256');res.end('{}');return;
  }
  if(url.pathname==='/auth/v1/token'){
    if(url.searchParams.get('grant_type')==='password') {
      if(body.email!==user.email||body.password!==mockPassword){res.statusCode=400;res.end(JSON.stringify({code:'invalid_credentials',msg:'Synthetic invalid credentials'}));return;}
      passwordLogins++;
      res.end(JSON.stringify({access_token:jwt(),refresh_token:'synthetic-refresh',token_type:'bearer',expires_in:3600,user}));return;
    }
    exchanges++;
    if(body.auth_code!=='synthetic-success') {res.statusCode=400;res.end(JSON.stringify({code:'otp_expired',msg:'Synthetic expired or already used link'}));return;}
    assert.equal(crypto.createHash('sha256').update(body.code_verifier).digest('base64url'),recovery.challenge);
    res.end(JSON.stringify({access_token:jwt(),refresh_token:'synthetic-refresh',token_type:'bearer',expires_in:3600,user}));return;
  }
  if(url.pathname==='/auth/v1/user'){
    if(req.headers.authorization?.endsWith('stale')) {res.statusCode=401;res.end(JSON.stringify({code:'session_not_found',msg:'Synthetic stale session'}));return;}

    if(req.method==='PUT'){assert(req.headers.authorization?.startsWith('Bearer '),'password update requires a session');assert.equal(body.password,'SyntheticPassword123!');mockPassword=body.password;assert(Object.keys(body).every(key=>['password','code_challenge','code_challenge_method'].includes(key)));updates++;}
    res.end(JSON.stringify(user));return;
  }
  if(url.pathname==='/auth/v1/logout'){res.end('{}');return;}
  res.end('[]');
 } catch(error) {apiError=error;res.statusCode=500;res.end(JSON.stringify({message:'Synthetic API assertion failed'}));}
});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let browser, child;
(async()=>{
 await new Promise(resolve=>api.listen(3099,'127.0.0.1',resolve));
 browser=await engine.launch({executablePath:process.env.CHROME_EXECUTABLE_PATH,headless:true});
 for(const mode of development?['live']:['live','coming_soon','under_construction']){
 child=spawn(process.execPath,[require.resolve('next/dist/bin/next'),development?'dev':'start','-p','3059'],{cwd:buildDir,env:{...process.env,APP_SITE_MODE:mode,NEXT_PUBLIC_SITE_URL:'https://1200hairstudio.ch',NEXT_PUBLIC_SUPABASE_URL:'http://127.0.0.1:3099',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'synthetic-anon-key',SUPABASE_SERVICE_ROLE_KEY:'synthetic-service-role-key'},stdio:'ignore'});
 for(let i=0;i<180;i++){try{await fetch(origin+'/en/reset-password');break;}catch{await delay(500);}}
 for(const locale of ['de','en']){
  const context=await browser.newContext(process.env.RECOVERY_MOBILE==='1'?{viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:3}:{});const page=await context.newPage();const errors=[];const traces=[];page.on('console',message=>{if(message.text().startsWith('[AUTH recovery dev]'))traces.push(message.text())});const formResponses=[];page.on('response',async response=>{if(new URL(response.url()).pathname.startsWith('/api/auth/')){try{const data=await response.json();formResponses.push({status:response.status(),code:data.code})}catch{}}});page.on('pageerror',error=>errors.push(error.message));
  await context.addInitScript(()=>{
    window.__recoveryVisibilityListeners=[];
    const add=window.addEventListener;
    window.addEventListener=function(type,callback,...options){
      if(type==='visibilitychange'&&typeof callback==='function')window.__recoveryVisibilityListeners.push(callback);
      return add.call(this,type,callback,...options);
    };
  });
  await context.addCookies([{name:'1200_locale',value:locale==='de'?'en':'de',url:origin,httpOnly:true,sameSite:'Lax'}]);
  // No browser traffic can reach a real Supabase project or send real notifications.
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    // The synthetic Auth user deliberately has no hosted customer record.
    // Stop after login's real Auth request and locale restoration; a stub
    // landing page avoids testing unrelated account/profile provisioning.
    if(url.origin===origin&&/^\/(de|en)\/account$/.test(url.pathname)&&route.request().isNavigationRequest())return route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>Synthetic login landing</title>'});
    if(url.origin===origin || url.origin==='http://127.0.0.1:3099')return route.continue();
    return route.abort();
  });
  accountExists=false;mockPassword='InitialSyntheticPassword123!';
  await page.goto(`${origin}/${locale}/register`);
  await page.locator('input[type=text]').fill('Synthetic User');
  await page.locator('input[type=email]').fill(user.email);
  await page.locator('input[type=tel]').fill('+41000000000');
  for(const field of await page.locator('input[type=password]').all())await field.fill('SyntheticPassword123!');
  await page.locator('form button[type=submit]').click();
  for(let i=0;!signupRedirect&&i<100;i++)await delay(50);
  assert.equal(signupRedirect,`${redirectOrigin}/${locale}/login`,JSON.stringify({formResponses,paths:requests.map(x=>x.path)}));
  signupRedirect=null;
  // A second full registration request is blocked server-side; no second provider signup.
  await page.goto(`${origin}/${locale}/register`);
  await page.locator('input[type=text]').fill('Synthetic User');
  await page.locator('input[type=email]').fill('  '+user.email.toUpperCase()+'  ');
  await page.locator('input[type=tel]').fill('+41000000000');
  for(const field of await page.locator('input[type=password]').all())await field.fill('SyntheticPassword123!');
  const signupCount=requests.filter(req=>req.path==='/auth/v1/signup').length;
  await page.locator('form button[type=submit]').click();
  await page.locator('form').getByRole('alert').waitFor();
  assert.equal(await page.locator('form').getByRole('alert').textContent(),require('../messages/'+locale+'.json').ui.mdd1e4aa4dbc3);
  assert.equal(requests.filter(req=>req.path==='/auth/v1/signup').length,signupCount);
  assert(await page.locator(`form a[href="/${locale}/login"]`).count());assert(await page.locator(`form a[href="/${locale}/forgot-password"]`).count());
  await page.goto(`${origin}/${locale}/forgot-password`);
  await page.locator('input[type=email]').fill(user.email);await page.locator('form button[type=submit]').click();
  await page.locator('form').getByRole('status').filter({hasText:require('../messages/'+locale+'.json').authRecovery.sent}).waitFor();
  for(let i=0;!recovery&&i<100;i++)await delay(50);
  assert.equal(recovery.redirect,`${redirectOrigin}/${locale}/reset-password`);
  // Inspect metadata only, never log the verifier or cookie value.
  const verifierCookies=(await context.cookies()).filter(cookie=>cookie.name.includes('-code-verifier'));
  assert(verifierCookies.length>0,'forgot-password response persists the PKCE verifier in the requesting browser');
  assert(verifierCookies.every(cookie=>cookie.path==='/'&&cookie.sameSite==='Lax'&&cookie.domain==='127.0.0.1'&&cookie.expires>Date.now()/1000));
  // Another browser has no verifier. The SDK must not exchange the code or
  // allow a password change there, even if the email token itself was valid.
  const other=await browser.newContext();const otherPage=await other.newPage();
  await other.route('**/*',route=>[origin,'http://127.0.0.1:3099'].includes(new URL(route.request().url()).origin)?route.continue():route.abort());
  const crossDeviceExchanges=exchanges;
  await otherPage.goto(`${origin}/${locale}/reset-password?code=synthetic-success`);
  await otherPage.getByRole('heading',{name:locale==='de'?'Ungültiger oder abgelaufener Link':'Invalid Or Expired Link'}).waitFor();
  assert.equal(exchanges,crossDeviceExchanges,'missing verifier must not exchange or fall back to a logged-in session');
  assert.equal(await otherPage.locator('input[type=password]').count(),0);
  await other.close();
  // Nonexistent account gets a distinct localized error without a recover request.
  const beforeUnknown=recoverRequests;
  await page.goto(`${origin}/${locale}/forgot-password`);
  await page.locator('input[type=email]').fill('missing@example.invalid');await page.locator('form button[type=submit]').click();
  await page.getByRole('alert').filter({hasText:require('../messages/'+locale+'.json').authRecovery.accountNotFound}).waitFor();
  assert.equal(recoverRequests,beforeUnknown);
  await page.goto(`${origin}/${locale}/forgot-password`);
  await page.locator('input[type=email]').fill('invalid');
  await page.locator('form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  await page.locator('form').getByRole('alert').waitFor();assert.equal(recoverRequests,beforeUnknown);
  const before=exchanges, beforeUpdates=updates;
  // A real browser cookie-backed session rejected by Auth must be removed by
  // middleware without deleting the fresh recovery verifier alongside it.
  const storageKey=verifierCookies[0].name.split('-code-verifier')[0];
  const staleSession={access_token:jwt()+'stale',refresh_token:'synthetic-stale-refresh',expires_at:Math.floor(Date.now()/1000)+3600,expires_in:3600,token_type:'bearer',user};
  await context.addCookies([{name:storageKey,value:'base64-'+Buffer.from(JSON.stringify(staleSession)).toString('base64url'),url:origin,sameSite:'Lax'}]);
  await page.goto(`${origin}/${locale}/reset-password?code=synthetic-success`);
  await page.locator('input[type=password]').first().waitFor();
  assert.equal(new URL(page.url()).pathname,`/${locale}/reset-password`);
  assert.equal(new URL(page.url()).search,'');
  assert.equal(await page.locator('input[type=password]').count(),2);
  assert.equal(exchanges,before+1,'one PKCE exchange');
  // Await the actual registered SDK visibility handler, rather than relying
  // on tab/window focus timing in a headless browser. No private state leaves
  // the browser and no second authorization-code exchange is performed.
  await page.bringToFront();
  await page.evaluate(async ()=>{
    if(!window.__recoveryVisibilityListeners.length)throw Error('Missing visibility listeners');
    for(const callback of window.__recoveryVisibilityListeners)await callback(new Event('visibilitychange'));
    await new Promise(requestAnimationFrame);
  });
  assert.equal(new URL(page.url()).search,'','successful exchange already cleaned the code');
  assert.equal(await page.locator('input[type=password]').count(),2,'same-session SIGNED_IN after cleanup must retain reset form');
  assert.equal(exchanges,before+1,'visibility recovery must not exchange the authorization code again');
  if(development){
    assert.equal(traces.filter(value=>value.endsWith('Code exchange started')).length,1);
    assert.equal(traces.filter(value=>value.endsWith('Code exchange succeeded')).length,1);
    assert(traces.some(value=>value.endsWith('Same recovery session reaffirmed')),'SDK visibility handler must reaffirm the verified recovery session');
    assert(!traces.some(value=>value.endsWith('Recovery state invalid')),'Strict Mode must retain verified recovery');
  }


  await page.locator('input[type=password]').nth(0).fill('SyntheticPassword123!');
  await page.locator('input[type=password]').nth(1).fill('DifferentPassword123!');
  await page.locator('form button[type=submit]').click();
  await page.locator('form .text-error').waitFor();assert.equal(updates,beforeUpdates,'mismatch must not submit a password update');
  await page.locator('input[type=password]').nth(1).fill('SyntheticPassword123!');
  await page.locator('form button[type=submit]').click();await page.waitForURL(`**/${locale}/login?reset=success`);
  assert.equal(updates,beforeUpdates+1,'one confirmed updateUser call');
  const beforeLogin=passwordLogins;
  await page.locator('input[type=email]').fill(user.email);
  await page.locator('input[type=password]').fill('InitialSyntheticPassword123!');
  await page.locator('form button[type=submit]').click();
  await page.locator('form .text-error').waitFor();assert.equal(passwordLogins,beforeLogin,'old password rejected');
  await page.locator('input[type=password]').fill('SyntheticPassword123!');
  const loginResponse=page.waitForResponse(response=>response.url().includes('/auth/v1/token?grant_type=password'));
  await page.locator('form button[type=submit]').click();
  assert.equal((await loginResponse).status(),200);assert.equal(passwordLogins,beforeLogin+1,'new password accepted by synthetic Auth');
  await page.waitForURL(url=>!url.searchParams.has('reset'),{waitUntil:'networkidle'});

  // Obtain another verifier so the invalid-code case exercises an actual failed SDK exchange.
  recovery=null;
  await page.goto(`${origin}/${locale}/forgot-password`);
  await page.locator('input[type=email]').fill(user.email);await page.locator('form button[type=submit]').click();
  for(let i=0;!recovery&&i<100;i++)await delay(50);
  assert(recovery);
  for(const suffix of ['?code=synthetic-used','','#error=access_denied&error_code=otp_expired&error_description=synthetic']){
    await page.goto('about:blank'); // Email verification redirects start a new document, not a hash-only navigation.
    await page.goto(`${origin}/${locale}/reset-password${suffix}`);
    await page.getByRole('heading',{name:locale==='de'?'Ungültiger oder abgelaufener Link':'Invalid Or Expired Link'}).waitFor();
    assert.equal(await page.locator('input[type=password]').count(),0);
    assert.equal(await page.locator(`a[href="/${locale}/forgot-password"]`).count(),1);
    assert.equal(new URL(page.url()).hash,'');assert.equal(new URL(page.url()).search,'');
  }
  assert.deepEqual(errors,[]);await context.close();recovery=null;
  console.log(`PASS ${mode}/${locale}: new/duplicate registration, distinct known/unknown recovery outcomes, invalid email, canonical redirect, real SDK S256 exchange, verifier cookies, stale-session preservation, cross-browser rejection, form, mocked updateUser/new-password login/old-password rejection, sign-out, invalid/expired/used links; no real accounts or emails`);
 }
 child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));child=null;
 }
 assert(requests.some(req=>req.path==='/auth/v1/logout'));assert.equal(apiError,undefined);
})().catch(error=>{console.error(error.message);process.exitCode=1}).finally(async()=>{await browser?.close();child?.kill('SIGTERM');await new Promise(resolve=>api.close(resolve));});
