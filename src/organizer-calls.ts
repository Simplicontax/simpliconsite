import type { SupabaseClient } from '@supabase/supabase-js';
import { questions } from './tax-questionnaire';

type Call = {client_id:string; full_name:string; missing:string[]; mine:boolean};
type Answers = Record<string, boolean>;
const keys = [...Object.keys(questions[1]), ...Object.keys(questions[2])];

function element<K extends keyof HTMLElementTagNameMap>(tag:K, text='', className='') {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function organizerCalls(client:SupabaseClient, toast:(text:string,error?:boolean)=>void) {
  const root = document.getElementById('callWorkspace')!;
  const list = document.getElementById('callList')!;
  const search = document.getElementById('callSearch') as HTMLInputElement;
  const refresh = document.getElementById('refreshCalls') as HTMLButtonElement;
  let generation = 0;
  const empty = element('p','No matching clients.');

  function filter() {
    const cards = [...list.querySelectorAll<HTMLElement>('.call-card')];
    for (const card of cards) {
      card.hidden = !card.querySelector('strong')!.textContent!.toLowerCase().includes(search.value.trim().toLowerCase());
    }
    empty.hidden = cards.some(card=>!card.hidden);
  }
  search.oninput = filter;

  function card(row:Call) {
    const box = element('article','','call-card');
    const head = element('div','','call-head');
    const info = element('div');
    const name = element('strong',row.full_name);
    const status = element('span');
    const count = element('b');
    const edit = element('button','Edit organizer');
    edit.type = 'button';
    const body = element('div');
    info.append(name,status);
    head.append(info,count,edit);
    box.append(head,body);
    let dirty = false;
    function updateHead() {
      status.textContent = row.mine ? 'Opened by you' : 'Awaiting submission';
      count.textContent = row.missing.length ? row.missing.length + ' unanswered' : 'All answers saved';
      edit.setAttribute('aria-expanded',String(body.hasChildNodes()));
      edit.textContent = body.hasChildNodes() ? 'Close editor' : 'Edit organizer';
    }
    updateHead();

    async function open() {
      edit.disabled = true;
      const {data,error} = await client.rpc('open_organizer_for_call',{client:row.client_id});
      edit.disabled = false;
      if (!box.isConnected) return;
      if (error || !data) return toast(error?.message || 'Unable to open this organizer.',true);
      row.mine = true;
      render(data as Answers);
    }
    edit.onclick = () => {
      if (!body.hasChildNodes()) return void open();
      if (dirty && !confirm('Discard unsaved changes to this organizer?')) return;
      dirty = false;
      body.replaceChildren();
      updateHead();
    };

    function render(saved: Answers) {
      row.missing = keys.filter(key=>typeof saved[key] !== 'boolean');
      const form = element('form');
      const toolbar = element('div','','call-toolbar');
      const progress = element('span');
      const filterLabel = element('label');
      const missingOnly = element('input');
      missingOnly.type='checkbox';
      filterLabel.append(missingOnly,'Unanswered only');
      toolbar.append(progress,filterLabel);
      form.append(toolbar);
      const groups: HTMLDivElement[] = [];
      for (const level of [1,2] as const) {
        const group = element('div','','call-group');
        group.append(element('h3', level===1 ? 'Overview' : 'Other items'));
        groups.push(group);
        for (const [key,prompt] of Object.entries(questions[level])) {
          const field = element('fieldset');
          const known = typeof saved[key] === 'boolean';
          field.classList.toggle('pending',!known);
          const legend = element('legend', prompt);
          if (!known) legend.append(element('small','Unanswered'));
          field.append(legend);
          for (const option of known ? ['Yes','No'] : ['Yes','No','Skip']) {
            const label = element('label');
            const input = element('input');
            input.type = 'radio';
            input.name = key;
            input.value = option;
            input.defaultChecked = known ? saved[key] === (option==='Yes') : option==='Skip';
            label.append(input,option);
            field.append(label);
          }
          group.append(field);
        }
        form.append(group);
      }
      missingOnly.disabled = !row.missing.length;
      missingOnly.onchange = () => {
        for (const group of groups) {
          for (const field of group.querySelectorAll('fieldset')) {
            field.hidden = missingOnly.checked && !field.classList.contains('pending');
          }
          group.hidden = !group.querySelector('fieldset:not([hidden])');
        }
      };
      const footer = element('div','','call-footer');
      const release = element('button','Finish editing','call-secondary');
      const undo = element('button','Undo changes','call-secondary');
      const save = element('button','Save answers');
      release.type = undo.type = 'button';
      save.type = 'submit';

      footer.append(release,undo,save);
      form.append(footer);
      function changes() {
        const answers: Answers = {};
        const values = new FormData(form);
        for (const key of keys) {
          const value = values.get(key);
          if ((value==='Yes'||value==='No') && saved[key] !== (value==='Yes')) answers[key] = value==='Yes';
        }
        return answers;
      }
      function sync() {
        const patch = changes();
        const total = Object.keys(patch).length;
        dirty = total > 0;
        save.disabled = undo.disabled = !dirty;
        release.disabled = dirty;
        form.classList.toggle('dirty',dirty);
        const done = keys.length-row.missing.filter(k=>!(k in patch)).length;
        progress.textContent = done + ' of ' + keys.length + ' answered' + (total ? ' · ' + total + ' unsaved' : '');
        for (const field of form.querySelectorAll('fieldset')) {
          const key = field.querySelector('input')!.name;
          field.classList.toggle('changed', key in patch);
          const badge = field.querySelector('small');
          if (badge) badge.textContent = key in patch ? 'New answer' : 'Unanswered';
        }
      }
      form.onchange = sync;
      undo.onclick = () => { form.reset(); missingOnly.dispatchEvent(new Event('change')); sync(); };
      release.onclick = async () => {
        if (dirty || !confirm('Finish editing? Saved answers will be kept.')) return;
        form.inert = edit.disabled = true;
        const {error} = await client.rpc('release_organizer_call',{client:row.client_id});
        if (!box.isConnected) return;
        form.inert = edit.disabled = false;
        if (error) return toast(error.message,true);
        body.replaceChildren();
        row.mine = false;
        updateHead();
        toast('Editor closed.');
      };
      form.onsubmit = async event => {
        event.preventDefault();
        if (!dirty || form.inert) return;
        const answers = changes();
        const original = Object.fromEntries(Object.keys(answers).filter(k=>k in saved).map(k=>[k,saved[k]]));
        form.inert = edit.disabled = true;
        save.textContent = 'Saving…';
        const {error} = await client.rpc('save_organizer_answers',{client:row.client_id,answers,original});
        if (!box.isConnected) return;
        form.inert = edit.disabled = false;
        save.textContent = 'Save answers';
        if (error) return toast(error.message,true);
        dirty = false;
        body.replaceChildren();
        updateHead();
        toast('Organizer answers saved.');
        await open();
      };
      body.replaceChildren(form);
      updateHead();
      sync();
    }
    return box;
  }
  async function load(manual=false){
    const spinner=manual?new Promise<void>(resolve=>window.setTimeout(resolve,720)):null;
    if(manual)refresh.setAttribute('aria-busy','true');
    const request=++generation;
    refresh.disabled=true;
    list.textContent='Loading organizers…';
    const data:Call[]=[];
    let error=false;
    for(;;){
      const page=await client.rpc('organizer_calls').range(data.length,data.length+499);
      if(generation!==request)return;
      if(page.error){error=true;break;}
      data.push(...page.data);
      if(page.data.length<500)break;
    }
    if(spinner)await spinner;
    if (generation!==request) return;
    refresh.removeAttribute('aria-busy');
    refresh.disabled=false;
    if (error) {list.textContent='Unable to load organizers. Try Refresh.';return;}
    list.replaceChildren(...(data as Call[]).map(card),empty);
    if (!data.length) {list.textContent='No organizers pending.';return;}
    filter();
  }
  refresh.onclick=()=>{
    if (list.querySelector('.dirty') && !confirm('Refresh and discard unsaved changes?')) return;
    void load(true);
  };
  return {
    open(){if(list.querySelector('form'))return;root.classList.remove('hidden');void load();},
    close(){generation++;root.classList.add('hidden');list.replaceChildren();search.value='';},
  };
}
