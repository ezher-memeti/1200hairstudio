// Read-only production UI check. Mock the server form response; block every remote mutation.
// This checks deployed routing/UI, NOT the server-generated redirect or hosted Auth configuration.
// This does NOT send recovery mail, verify a real code, or modify a production account.
const assert = require('node:assert/strict');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
let checkpoint='launch';
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE_PATH,headless:true});
  try {
    for(const locale of ['de','en']){
      const context=await browser.newContext();const page=await context.newPage();const destinations=[];const blockedMethods=[];
      try {
        await context.route('**/*',async route=>{
          const request=route.request(),url=new URL(request.url());
          if(request.method()==='POST'&&url.pathname==='/api/auth/recovery/status')return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,code:'verification_required'})});
          if(request.method()==='POST'&&url.pathname==='/api/auth/forgot-password'){
            const body=request.postDataJSON();
            assert.equal(body.email,'synthetic@example.invalid');assert.equal(body.locale,locale);
            destinations.push({origin:url.origin,path:url.pathname,locale:body.locale});
            return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,code:'email_sent'})});
          }
          if(!['GET','HEAD','OPTIONS'].includes(request.method())){blockedMethods.push({method:request.method(),origin:url.origin,path:url.pathname});return route.abort();}
          return route.continue();
        });
        checkpoint=locale+' loading forgot-password';
        const response=await page.goto(`https://1200hairstudio.ch/${locale}/forgot-password`,{waitUntil:'domcontentloaded'});
        assert.equal(response.status(),200);
        await page.waitForLoadState('networkidle');
        checkpoint=locale+' filling form';
        await page.locator('form input[type=email]').fill('synthetic@example.invalid');
        await page.locator('form button[type=submit]').click();
        for(let i=0;destinations.length===0&&i<100;i++)await page.waitForTimeout(100);
        checkpoint=locale+' checking intercepted redirect';
        console.log('Observed safe destination metadata: '+JSON.stringify(destinations));
        if(!destinations.length)console.log('Blocked mutation metadata: '+JSON.stringify(blockedMethods));
        assert.deepEqual(destinations,[{origin:'https://1200hairstudio.ch',path:'/api/auth/forgot-password',locale}]);
        await page.goto(`https://www.1200hairstudio.ch/${locale}/reset-password`,{waitUntil:'domcontentloaded'});
        assert.equal(new URL(page.url()).origin,'https://1200hairstudio.ch');assert.equal(new URL(page.url()).pathname,`/${locale}/forgot-password`);
        await page.getByLabel(require('../messages/'+locale+'.json').recoveryOtp.codeLabel,{exact:true}).waitFor();
        assert.equal(await page.locator('input[type=password]').count(),0,'no recovery proof cannot update a password');
        console.log(`PASS deployed ${locale}: localized form uses server endpoint (response mocked); www reset URL preserves locale on canonical domain; no-proof reset rejected. No email, code exchange or account mutation.`);
      } finally {await context.close();}
    }
  } finally {await browser.close();}
})().catch(()=>{console.error('FAIL deployed recovery redirect check at '+checkpoint+'. No Auth mutations were sent; inspect the deployed build/configuration.');process.exitCode=1});
