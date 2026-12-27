import path from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {parsePublicOrigin} from './origin.js'

// Generates zero-secret MCP client snippets pointing to the single stable stdio launcher.
export function clientConfigs(repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), {remoteUrl, autoStart = false} = {}) {
  const launcher = path.join(repoDir, 'local', 'mcp-launch.js')
  const nodeBin = process.execPath
  const args = [launcher]
  let remote = null
  if (remoteUrl !== undefined && remoteUrl !== null && remoteUrl !== '') {
    if (autoStart) throw Error('auto_start_local_only')
    const parsed = parsePublicOrigin(remoteUrl)
    if (!parsed) throw Error('invalid_public_origin')
    remote = parsed.origin
    args.push('--remote=' + remote)
  } else if (autoStart) {
    args.push('--auto-start')
  }
  const argsToml = args.map(a => JSON.stringify(a)).join(', ')
  return {
    launcher,
    ...(remote ? {remote} : {}),
    ...(autoStart ? {autoStart: true} : {}),
    codexToml: `[mcp_servers.dumen]\ncommand = ${JSON.stringify(nodeBin)}\nargs = [${argsToml}]\n`,
    claudeJson: {mcpServers: {dumen: {command: nodeBin, args: [...args]}}},
    geminiJson: {mcpServers: {dumen: {command: nodeBin, args: [...args]}}},
    stdio: {command: nodeBin, args: [...args]}
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let remoteUrl
  let autoStart = false
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i]
    if (arg.startsWith('--remote=')) remoteUrl = arg.slice('--remote='.length)
    else if (arg === '--remote' && i + 1 < process.argv.length) remoteUrl = process.argv[++i]
    else if (arg === '--auto-start') autoStart = true
  }
  console.log(JSON.stringify(clientConfigs(undefined, {remoteUrl, autoStart}), null, 2))
}
