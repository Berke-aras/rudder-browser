// Single synthetic task. Ownership belongs to one tab, not a claimed agent name.
export function createTask(now = Date.now) {
  let state = 'waiting', rev = 1, owner = null
  const deadline = now() + 600_000
  let lease = 0
  const result = { amount: '420.00', currency: 'TRY' }
  function change(next, who = null) {
    state = next
    owner = who
    lease = now() + 120_000
    rev++
  }
  function expire() {
    if (['done', 'expired', 'cancelled'].includes(state)) return
    if (now() >= deadline) change('expired')
    else if (owner && now() >= lease) change('waiting')
  }
  function agent() {
    expire()
    if (state === 'done') return {state, rev, result}
    if (owner) return {state:'waiting'}
    return {state, rev}
  }
  function handle(action, who, version) {
    expire()
    if (!who || !/^[a-f0-9-]{36}$/.test(who)) return {error:'invalid_client'}
    if (action !== 'view') {
      if (version !== rev) return {error:'stale_ref'}
      if (owner && owner !== who) return {error:'busy'}
      if (action === 'take' && state === 'waiting') change('human', who)
      else if (action === 'verify' && state === 'human') change('review', who)
      else if (action === 'share' && state === 'review') change('done')
      else if (action === 'release' && owner) change('waiting')
      else if (action === 'cancel' && (owner || state === 'waiting')) change('cancelled')
      else return {error:'invalid_transition'}
    }
    if (owner && owner !== who) return {state:'busy'}
    if (state === 'review') return {state, rev, result}
    return {state, rev}
  }
  return {agent, handle}
}
