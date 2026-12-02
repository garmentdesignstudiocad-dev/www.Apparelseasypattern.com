(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./admin-voice-size'));
  else { root.AEPAdminVoice = factory(root.AEPVoiceSize); root.AEPAdminVoice.mount(root.document, root); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (sizes) {
  'use strict';
  const routes = {
    dashboard: '/admin',
    products: '/admin/products',
    'all products': '/admin/products',
    orders: '/admin/orders',
    'recent orders': '/admin/orders',
    customers: '/admin/customers',
    'customer list': '/admin/customers',
    leads: '/admin/leads',
    'new leads': '/admin/leads',
    enquiries: '/admin/leads',
    'customer enquiries': '/admin/leads',
    settings: '/admin/settings/website',
    'website settings': '/admin/settings/website'
  };
  const fields = { title: 'name', description: 'description', 'base price': 'base_price', 'physical price': 'physical_price', 'trial price': 'trial_price', 'tech pack price': 'tech_pack_price' };
  const sections = {
    'photo upload': 'step-3-media',
    'product gallery': 'step-3-media',
    'pdf upload': 'pdf-preview-management',
    'publishing options': 'step-6-review',
    'product publishing options': 'step-6-review'
  };
  function parse(raw) {
    const transcript = String(raw || '').trim();
    const fail = { recognized: false, transcript, error: 'Unsupported command. Use one of the examples.' };
    if (!transcript || transcript.length > 3200) return fail;
    const clean = transcript.replace(/\s+/g, ' ').trim();
    if (/^(?:please\s+)?(?:publish|unpublish|activate|deactivate|delete|remove|drop|refund|send\s+(?:email|whatsapp|message))\b/i.test(clean)
      || /\b(?:mark\s+(?:order\s+)?paid|payment\s+status|password|secret|\.env|javascript:|\.\.\/)/i.test(clean)) {
      return fail;
    }
    let m = clean.match(/^(?:open|go to|show) (?:the )?(dashboard|all products|products|recent orders|orders|customer list|customers|new leads|leads|customer enquiries|enquiries|website settings|settings)\.?$/i);
    if (m) return { recognized: true, action: 'navigate', url: routes[m[1].toLowerCase()], transcript, summary: 'Open ' + m[1] };
    m = clean.match(/^(?:open|go to|show) (?:the )?(photo upload|product gallery|pdf upload|product publishing options|publishing options)\.?$/i);
    if (m) return { recognized: true, action: 'section', id: sections[m[1].toLowerCase()], transcript, summary: 'Go to ' + m[1] + ' (manual confirmation required before changes)' };
    m = clean.match(/^open (product|order|enquiry|lead) (.+?)\.?$/i);
    if (m) {
      const kind = m[1].toLowerCase(), target = m[2].trim();
      if (/^[a-f\d]{24}$/i.test(target)) return { recognized: true, action: 'navigate', url: '/admin/' + (kind === 'product' ? 'products/' + target + '/edit' : kind === 'order' ? 'orders/' + target : 'leads/' + target), transcript, summary: 'Open ' + kind + ' ' + target };
      if (kind === 'product' && target.length <= 160 && !/[<>]/.test(target)) return { recognized: true, action: 'product', target, transcript, summary: 'Open product with exact name: ' + target };
      return fail;
    }
    const sizeEarly = sizes.parseVoiceCommand(clean);
    if (sizeEarly.recognized && sizeEarly.action !== 'remove') return { recognized: true, action: 'size', sizeCommand: sizeEarly, transcript, summary: sizeEarly.summary };
    m = clean.match(/^(?:set|change|update|propose) (?:product )?(title|description|base price|physical price|trial price|tech pack price) to ([\s\S]+)$/i);
    if (m) {
      const label = m[1].toLowerCase();
      let value = m[2].trim();
      if (label.includes('price')) value = value.replace(/^(?:INR|Rs\.?|₹)\s*/i, '').replace(/\s*(?:rupees?|INR)\.?$/i, '').replace(/\.$/, '').replace(/,/g, '').trim();
      if (label.includes('price') && (!/^\d+(?:\.\d{1,2})?$/.test(value) || !Number.isFinite(Number(value)))) return fail;
      if (value.length > (label === 'title' ? 160 : 3000)) return fail;
      return { recognized: true, action: 'field', field: fields[label], value, transcript, summary: 'Set ' + label + ' to "' + value + '" in the unsaved form' };
    }
    m = clean.match(/^open (.+?)\.?$/i);
    if (m) {
      const target = m[1].trim();
      if (target.length <= 160 && !/[/.<>:]/.test(target) && !/^(?:order|enquiry|lead)\b/i.test(target)) {
        return { recognized: true, action: 'product', target, transcript, summary: 'Open product with exact name: ' + target };
      }
    }
    return fail;
  }
  function applyField(doc, command) {
    if (command.action !== 'field' || !Object.values(fields).includes(command.field)) throw new Error('Unsupported field.');
    const form = doc.getElementById('admin-product-form');
    const input = form && form.elements.namedItem(command.field);
    if (!input || input.disabled || input.readOnly || input.closest('.step-section--locked')) throw new Error('Open and unlock the product editor section first.');
    const old = input.value;
    input.value = command.value;
    if ((input.maxLength > 0 && input.value.length > input.maxLength) || !input.checkValidity()) {
      input.value = old;
      throw new Error('Value does not meet the existing field validation.');
    }
    const EventClass = doc.defaultView.Event;
    input.dispatchEvent(new EventClass('input', { bubbles: true }));
    input.dispatchEvent(new EventClass('change', { bubbles: true }));
  }
  function mount(doc, win) {
    const panel = doc.getElementById('admin-voice-engine');
    if (!panel || panel.aepVoiceMounted) return;
    panel.aepVoiceMounted = true;
    const el = name => doc.getElementById('admin-voice-' + name);
    let pending = null, recognition = null, dirty = false, revision = 0;
    const status = text => { el('status').textContent = text; };
    const clear = () => { revision++; pending = null; el('confirm').disabled = true; };
    const stopListening = () => {
      const previous = recognition;
      recognition = null;
      if (previous) previous.abort();
      el('mic').textContent = 'Start Listening';
    };
    doc.addEventListener('input', event => { if (event.target.closest('form')) dirty = true; });
    doc.addEventListener('change', event => { if (event.target.closest('form')) dirty = true; });
    const preview = async () => {
      clear();
      stopListening();
      const requestRevision = revision;
      const cmd = parse(el('input').value);
      el('transcript').textContent = cmd.transcript;
      el('action').textContent = cmd.recognized ? cmd.summary : 'No supported action';
      if (cmd.action === 'product') {
        try {
          const local = Array.from(doc.querySelectorAll('a[data-voice-product]')).filter(a => a.dataset.voiceProduct.toLowerCase() === cmd.target.toLowerCase());
          let url;
          if (local.length === 1) url = local[0].getAttribute('href');
          else {
            status('Looking up exact product name...');
            const response = await win.fetch('/admin/api/products?exact=1&q=' + encodeURIComponent(cmd.target), { headers: { Accept: 'application/json' } });
            if (!response.ok || response.redirected) throw new Error('Product lookup unavailable. Sign in again if your session expired.');
            const data = await response.json();
            const matches = (Array.isArray(data.products) ? data.products : []).filter(p => String(p.name).toLowerCase() === cmd.target.toLowerCase());
            if (matches.length !== 1) throw new Error('No unique exact product name found. Use its record ID.');
            url = '/admin/products/' + matches[0].id + '/edit';
          }
          if (!/^\/admin\/products\/[a-f\d]{24}\/edit$/i.test(url)) throw new Error('Invalid product link.');
          if (revision !== requestRevision) return;
          cmd.action = 'navigate'; cmd.url = url;
          el('action').textContent = cmd.summary + ' (' + url + ')';
        } catch (error) { if (revision === requestRevision) status(error.message); return; }
      }
      if (revision !== requestRevision) return;
      status(cmd.recognized ? 'Review the action, then confirm.' : cmd.error);
      if (cmd.recognized) { pending = cmd; el('confirm').disabled = false; }
    };
    el('input').addEventListener('input', () => { clear(); stopListening(); });
    el('preview').addEventListener('click', preview);
    el('cancel').addEventListener('click', () => { clear(); stopListening(); status('Cancelled. No changes applied.'); });
    el('confirm').addEventListener('click', () => {
      const cmd = pending;
      clear();
      if (!cmd) return;
      try {
        if (cmd.action === 'field') { applyField(doc, cmd); dirty = true; status('Applied to unsaved form. Review and manually Save Draft.'); return; }
        if (cmd.action === 'size') {
          if (!win.AEPApplyProductSizeCommand) throw new Error('Open a product editor to manage sizes.');
          const message = win.AEPApplyProductSizeCommand(cmd.sizeCommand);
          dirty = dirty || cmd.sizeCommand.action !== 'list';
          status(message); return;
        }
        if (cmd.action === 'section') {
          const section = doc.getElementById(cmd.id);
          if (!section || section.classList.contains('step-section--locked')) throw new Error('Open and unlock the product editor section first.');
          section.scrollIntoView({ behavior: 'smooth', block: 'start' }); status(cmd.summary); return;
        }
        if (dirty && !win.confirm('Leave this page? Unsaved form changes may be lost.')) { status('Navigation cancelled.'); return; }
        win.location.assign(cmd.url);
      } catch (error) { status(error.message); }
    });
    el('mic').addEventListener('click', () => {
      clear();
      const Speech = win.SpeechRecognition || win.webkitSpeechRecognition;
      if (!Speech) { status('Speech recognition is unavailable. Type a command instead.'); return; }
      if (recognition) { stopListening(); status('Stopped listening.'); return; }
      try {
        recognition = new Speech(); recognition.lang = 'en-IN'; recognition.interimResults = false; recognition.maxAlternatives = 1;
        const current = recognition;
        recognition.onresult = event => { if (recognition !== current) return; el('input').value = event.results[0][0].transcript; preview(); };
        recognition.onerror = () => { if (recognition !== current) return; clear(); status('Speech recognition failed. Type a command instead.'); };
        recognition.onend = () => { if (recognition === current) { recognition = null; el('mic').textContent = 'Start Listening'; } };
        el('mic').textContent = 'Stop Listening';
        recognition.start(); status('Listening…');
      } catch (_) { recognition = null; status('Speech recognition unavailable. Type a command instead.'); }
    });
  }
  return { parse, applyField, mount };
}));
