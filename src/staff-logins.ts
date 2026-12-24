import type { SupabaseClient } from '@supabase/supabase-js'

type Login = {
  request_id:string, full_name:string, email:string, staff_role:string,
  state:'pending'|'approved', pc_name:string|null, user_agent:string|null,
  ip:string|null, requested_at:string, last_seen:string
}
type Action = 'approve'|'reject'|'revoke'|'revoke_all'
const verbs = {approve:'Approve',reject:'Reject',revoke:'End session',revoke_all:'End all sessions'}
const node = <T extends HTMLElement = HTMLElement>(id:string) => document.getElementById(id) as T
const time = new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})

function browserInfo(agent:string|null) {
  const ua = agent ?? ''
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Unknown browser'
  const system = /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'macOS'
    : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : ''
  return [browser,system].filter(Boolean).join(' · ')
}

function field(title:string, subtitle:string) {
  const box = document.createElement('div')
  const heading = document.createElement('strong')
  const detail = document.createElement('small')
  heading.textContent = title
  detail.textContent = subtitle
  box.append(heading,detail)
  return box
}

export function staffLogins(client:SupabaseClient, notify:(message:string)=>void) {
  const dialog = node<HTMLDialogElement>('loginDecision')
  const confirmButton = node<HTMLButtonElement>('confirmDecision')
  const pc = node<HTMLInputElement>('loginComputer')
  const badge = node('pendingLoginCount')
  const endAll = node<HTMLButtonElement>('endAllLogins')
  const refresh = node<HTMLButtonElement>('refreshLogins')
  let timer:number|undefined
  let generation = 0
  let previous:Login[]|undefined
  let decision:{action:Action, request?:string}|undefined

  function choose(action:Action, login?:Login) {
    decision = {action,request:login?.request_id}
    const approving = action==='approve'
    node('decisionTitle').textContent = approving ? 'Approve sign-in?' : action==='reject' ? 'Reject sign-in?' : verbs[action]+'?'
    node('decisionInfo').textContent = !login ? 'This will end every approved staff session. Admins, clients and pending requests are unaffected.'
      : approving ? 'Confirm the reference '+login.request_id.slice(0,8).toUpperCase()+' with '+login.full_name+' before approving this sign-in.'
      : login.full_name+' will need a new sign-in and approval to access the workspace on this browser.'
    pc.value = ''
    node('pcLabel').classList.toggle('hidden',!approving)
    node('decisionError').textContent = ''
    confirmButton.textContent = verbs[action]
    confirmButton.className = 'login-btn '+(approving?'approve':'danger')
    dialog.showModal()
  }

  function row(login:Login) {
    const pending = login.state==='pending'
    const line = document.createElement('article')
    line.className = 'login-row'
    const name = login.full_name || login.email
    const role = login.staff_role==='assistant' ? 'Tax assistant' : login.staff_role==='reviewer' ? 'Reviewer' : 'Preparer'
    const person = field(name,login.email)
    const label = document.createElement('span')
    label.textContent = role
    person.prepend(label)
    const agent = browserInfo(login.user_agent)
    const device = field(login.pc_name || agent, (login.pc_name ? agent+' · ' : '') + (login.ip || 'IP unavailable'))
    const ref = login.request_id.slice(0,8).toUpperCase()
    const stamp = field(pending?'Requested':'Last seen',time.format(new Date(pending?login.requested_at:login.last_seen)))
    device.prepend(Object.assign(document.createElement('span'),{textContent:'Ref '+ref}))
    const actions = document.createElement('div')
    actions.className = 'login-actions'
    const options:Action[] = pending?['reject','approve']:['revoke']
    for (const action of options) {
      const button = document.createElement('button')
      button.className = 'login-btn '+(action==='approve'?'approve':'danger')
      button.textContent = verbs[action]
      button.setAttribute('aria-label',verbs[action]+' · '+name+' · '+ref)
      button.onclick = ()=>choose(action,login)
      actions.append(button)
    }
    line.append(person,device,stamp,actions)
    return line
  }

  function render(rows:Login[]) {
    const pending = rows.filter(r=>r.state==='pending')
    const approved = rows.filter(r=>r.state==='approved')
    badge.classList.toggle('hidden',!pending.length)
    badge.textContent = node('waitingCount').textContent = String(pending.length)
    node('activeCount').textContent = String(approved.length)
    endAll.disabled = !approved.length
    for(const [items,id,message] of [[pending,'loginRequests','No sign-ins are waiting for approval.'],
      [approved,'activeLogins','No active staff sessions.']] as const) {
      const list = node(id)
      if(items.length) list.replaceChildren(...items.map(row))
      else list.replaceChildren(Object.assign(document.createElement('p'),{textContent:message}))
    }
  }

  async function load() {
    const version = ++generation
    refresh.disabled = true
    const {data,error} = await client.rpc('admin_staff_logins')
    if(version!==generation) return
    refresh.disabled = false
    node('loginError').classList.toggle('hidden',!error)
    if(error) {
      node('loginError').textContent = 'Couldn’t refresh sign-ins. The list may be out of date.'
      return
    }
    const rows = data as Login[]
    if(JSON.stringify(rows)===JSON.stringify(previous)) return
    const added = rows.filter(r=>r.state==='pending' && !previous?.some(old=>old.request_id===r.request_id))
    if(added.length && node('loginsView').classList.contains('hidden'))
      notify(added.length===1 ? added[0].full_name+' requested access. Open Sign-ins to review.' : 'New requests are waiting in Sign-ins.')
    previous = rows
    render(rows)
  }

  node('decisionForm').onsubmit = async event=>{
    event.preventDefault()
    if(!decision || confirmButton.disabled) return
    const current = decision
    confirmButton.disabled = true
    const {error} = await client.rpc('manage_staff_login',{
      action:current.action, request:current.request??null, pc_label:current.action==='approve'?pc.value.trim()||null:null
    })
    confirmButton.disabled = false
    if(current!==decision) return
    if(error) node('decisionError').textContent = 'Couldn’t update this session. Refresh the list and try again.'
    else {
      dialog.close()
      notify(({approve:'Sign-in approved.',reject:'Sign-in rejected.',revoke:'Staff session ended.',revoke_all:'All staff sessions ended.'})[current.action])
    }
    void load()
  }
  endAll.onclick = ()=>choose('revoke_all')
  refresh.onclick = ()=>void load()
  node('cancelDecision').onclick = ()=>dialog.close()
  dialog.onclose = ()=>{decision=undefined}
  return {
    start(){
      if(timer!==undefined) return
      void load()
      timer = window.setInterval(()=>{if(!document.hidden && !refresh.disabled) void load()},10000)
    },
    refresh:load,
    stop(){
      generation++
      window.clearInterval(timer)
      timer = previous = decision = undefined
      dialog.close()
      render([])
    }
  }
}
