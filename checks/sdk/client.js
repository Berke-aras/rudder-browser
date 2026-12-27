import assert from 'node:assert/strict'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'

export async function standardClient(port,operatorUrl,op){
  const transport=new StdioClientTransport({
    command:process.execPath,args:['local/mcp.js','--pair',String(port)],env:{}
  })
  const client=new Client({name:'dumen-check',version:'1.0.0'})
  try{
    await client.connect(transport)
    const {tools}=await client.listTools()
    assert.deepEqual(tools.map(t=>t.name),['dumen'])
    const call=async args=>{
      const response=await client.callTool({name:'dumen',arguments:{args}})
      assert.equal(response.content.length,1)
      const data=JSON.parse(response.content[0].text)
      assert.equal(!!response.isError,!!data.error)
      return data
    }
    const pending=await call(['list'])
    assert.equal(pending.error,'pair_required')
    assert.match(pending.code,/^[a-f0-9]{8}$/)
    await op.goto(operatorUrl)
    await op.getByText('MCP · '+pending.code,{exact:true}).waitFor({timeout:4000})
    await op.getByRole('button',{name:'Okuma izni ver'}).click()
    await op.getByText(/Okuma izni etkin/).waitFor({timeout:4000})
    assert.deepEqual(await call(['list']),{items:[]})
    return {call,close:()=>client.close()}
  }catch(e){await client.close();throw e}
}
