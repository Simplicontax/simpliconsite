import type { SupabaseClient } from '@supabase/supabase-js';
import { questions } from './tax-questionnaire';

type Call = {client_id:string; full_name:string; missing:string[]};
const prompts:Record<string,string> = {...questions[1], ...questions[2]};

export function organizerCalls(client:SupabaseClient, toast:(text:string,error?:boolean)=>void) {
  const root = document.getElementById('callWorkspace')!;
  const list = document.getElementById('callList')!;
  const search = document.getElementById('callSearch') as HTMLInputElement;
  let generation = 0;
  function filter() {
    for (const card of list.querySelectorAll('details')) {
      card.hidden = !card.querySelector('summary')!.textContent!.toLowerCase().includes(search.value.trim().toLowerCase());
    }
  }
  search.oninput = filter;

  function card(row:Call) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const name = document.createElement('strong');
    name.textContent = row.full_name;
    const count = document.createElement('b');
    count.textContent = row.missing.length + ' remaining';
    summary.append(name,count);
    const form = document.createElement('form');
    for (const key of row.missing) {
      if (!Object.hasOwnProperty.call(prompts,key)) continue;
      const field = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = prompts[key];
      field.append(legend);
      for (const option of ['Yes','No','Skip']) {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type='radio';
        input.name=key;
        input.value=option;
        input.checked=option==='Skip';
        label.append(input,option);
        field.append(label);
      }
      form.append(field);
    }
    const save = document.createElement('button');
    save.textContent='Save confirmed answers';
    form.append(save);
    form.onsubmit=async event=>{
      event.preventDefault();
      const answers = Object.fromEntries([...new FormData(form)].filter(([,v])=>v!=='Skip').map(([k,v])=>[k,v==='Yes']));
      if (!Object.keys(answers).length) return toast('Select at least one answer.',true);
      save.disabled=true;
      const {error}=await client.rpc('fill_organizer_gaps',{client:row.client_id,answers});
      save.disabled=false;
      if (!details.isConnected) return;
      if (error) return toast(error.message,true);
      const {data,error:reloadError}=await client.rpc('organizer_calls');
      if (!details.isConnected) return;
      if (reloadError) return void load();
      const updated=(data as Call[]).find(item=>item.client_id===row.client_id);
      if (updated) details.replaceWith(card(updated));
      else details.remove();
      if (!list.children.length) list.textContent='No calls pending.';
      toast('Confirmed answers saved.');
    };
    details.append(summary,form);
    return details;
  }
  async function load(){
    const request=++generation;
    list.textContent='Loading organizers…';
    const {data,error}=await client.rpc('organizer_calls');
    if (generation!==request) return;
    if (error) {list.textContent='Unable to load calls. Try Refresh.';return;}
    list.replaceChildren(...(data as Call[]).map(card));
    if (!list.children.length) list.textContent='No calls pending.';
    filter();
  }
  document.getElementById('refreshCalls')!.onclick=()=>void load();
  return {
    open(){root.classList.remove('hidden');void load();},
    close(){generation++;root.classList.add('hidden');list.replaceChildren();search.value='';},
  };
}
