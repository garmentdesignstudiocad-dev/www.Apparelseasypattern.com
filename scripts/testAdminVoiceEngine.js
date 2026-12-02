const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ejs = require('ejs');
const engine = require('../public/js/admin-voice');
const auth = require('../middleware/adminAuth');
function fixture() {
  const nodes = {};
  for (const name of ['engine','input','preview','confirm','cancel','mic','transcript','action','status']) nodes['admin-voice-'+name] = { value:'', textContent:'', disabled:false, handlers:{}, addEventListener(k, f){ this.handlers[k]=f; } };
  const events=[];
  const field={ value:'Original', disabled:false, readOnly:false, maxLength:160, closest(){return null;}, checkValidity(){return this.value !== 'invalid';}, dispatchEvent(e){events.push(e.type);} };
  const form={elements:{namedItem(name){return ['name','description','base_price','physical_price','tech_pack_price'].includes(name) ? field : null;}}};
  nodes['admin-product-form']=form;
  const doc={getElementById(id){return nodes[id];}, defaultView:{Event}, addEventListener(){}, querySelectorAll(){return [];} };
  const navigations=[], sizeCalls=[];
  const win={location:{assign(url){navigations.push(url);}},confirm(){return false;},AEPApplyProductSizeCommand(cmd){sizeCalls.push(cmd.transcript);}};
  engine.mount(doc,win);
  const click=name=>nodes['admin-voice-'+name].handlers.click();
  const preview=text=>{nodes['admin-voice-input'].value=text;click('preview');};
  return {nodes,doc,win,field,events,navigations,sizeCalls,click,preview};
}
test('allowlisted navigation, sections, record IDs and exact product names',()=>{
  for(const name of ['dashboard','products','orders','customers','leads','settings']) assert.equal(engine.parse('Open '+name).action,'navigate');
  for(const name of ['photo upload','PDF upload']) assert.equal(engine.parse('Open '+name).action,'section');
  const id='1234567890abcdef12345678';
  assert.equal(engine.parse('Open order '+id).url,'/admin/orders/'+id);
  assert.equal(engine.parse('Open enquiry '+id).url,'/admin/leads/'+id);
  assert.equal(engine.parse('Open product '+id).url,'/admin/products/'+id+'/edit');
  assert.equal(engine.parse('Open product Linen Shirt').action,'product');
});
test('dangerous actions, invalid prices and oversized text rejected',()=>{
  for(const text of ['publish product','delete product','delete size M','remove size M','send message','set payment status to paid','open order ../../logout','javascript:alert(1)','set base price to -1','set base price to Infinity','set base price to 1e4','set title to '+ 'a'.repeat(161)]) assert.equal(engine.parse(text).recognized,false,text);
  assert.equal(engine.parse('Set description to <script>alert(1)</script>').action,'field'); // assigned only as value, never HTML
});
test('size grammar delegates to existing parser',()=>{
  for(const text of ['Add size 5XL, numeric 52','Change XL numeric size to 44','Disable size 7XL','Enable size M','Show available sizes']) assert.equal(engine.parse(text).action,'size');
  const f=fixture();f.preview('Add size 5XL, numeric 52');assert.equal(f.sizeCalls.length,0);f.click('confirm');assert.deepEqual(f.sizeCalls,['Add size 5XL, numeric 52']);assert.equal(f.field.value,'Original');
});
test('preview does not mutate; confirmation changes unsaved field once with input/change events',()=>{
  const f=fixture();f.preview('Set title to Linen Shirt');assert.equal(f.field.value,'Original');assert.match(f.nodes['admin-voice-action'].textContent,/Linen Shirt/);f.click('confirm');assert.equal(f.field.value,'Linen Shirt');assert.deepEqual(f.events,['input','change']);f.click('confirm');assert.equal(f.events.length,2);assert.equal(f.navigations.length,0);
});
test('cancel and editing transcript invalidate pending action',()=>{
  const f=fixture();f.preview('Set title to Linen');f.click('cancel');f.click('confirm');assert.equal(f.field.value,'Original');f.preview('Set title to Linen');f.nodes['admin-voice-input'].handlers.input();f.click('confirm');assert.equal(f.field.value,'Original');
});
test('description and price update; invalid, locked and missing fields stay unchanged',()=>{
  const f=fixture();
  for(const text of ['Set description to Soft linen','Propose base price to 499','Set physical price to 299','Set tech pack price to 99']) {f.preview(text);f.click('confirm');assert.equal(f.field.value,engine.parse(text).value);}
  f.preview('Set title to invalid');f.click('confirm');assert.equal(f.field.value,'99');
  f.field.disabled=true;f.preview('Set title to Changed');f.click('confirm');assert.equal(f.field.value,'99');
  delete f.nodes['admin-product-form'];f.preview('Set title to Changed');f.click('confirm');assert.equal(f.field.value,'99');
});
test('navigation confirms, protects dirty fields; product ambiguity fails closed',()=>{
  const f=fixture();f.preview('Open orders');assert.equal(f.navigations.length,0);f.click('confirm');assert.deepEqual(f.navigations,['/admin/orders']);
  f.preview('Open product Unknown');f.click('confirm');assert.equal(f.navigations.length,1);
  f.preview('Set title to Linen');f.click('confirm');f.preview('Open orders');f.click('confirm');assert.equal(f.navigations.length,1);
});
test('manual fallback and absent unauthorized panel',()=>{
  const f=fixture();f.click('mic');assert.match(f.nodes['admin-voice-status'].textContent,/Type a command/);
  engine.mount({getElementById(){return null;}},{});
});
test('real Admin middleware gates panel rendering for unauthenticated and authenticated sessions',()=>{
  const template=fs.readFileSync('views/partials/admin_voice.ejs','utf8');
  for(const session of [undefined,{}, {isAdmin:false}]) {
    const res={locals:{},redirect(path){assert.equal(path,'/admin/login');}};
    auth({session},res,()=>assert.fail('unauthorized next'));
    assert.equal(ejs.render(template,res.locals).trim(),'');
  }
  const res={locals:{}};let allowed=false;auth({session:{isAdmin:true}},res,()=>{allowed=true;});assert.ok(allowed);assert.match(ejs.render(template,res.locals),/id="admin-voice-engine"/);
});
test('existing target routes retain Admin guards',()=>{
  const source=fs.readFileSync('routes/admin.js','utf8');
  for(const route of ['/products','/products/:id/edit','/orders','/orders/:id','/customers']) assert.ok(source.includes("router.get('"+route+"', adminAuth"),route);
  for(const file of ['routes/adminBusiness.js','routes/adminSettings.js']) assert.match(fs.readFileSync(file,'utf8'),/router.use\((?:adminAuth|require\('\.\.\/middleware\/adminAuth'\))/);
});
test('compile every affected EJS template',()=>{
  for(const filename of ['views/partials/admin_header.ejs','views/partials/admin_voice.ejs','views/admin/product-editor.ejs','views/admin/product-list.ejs']) ejs.compile(fs.readFileSync(filename,'utf8'),{filename});
});
