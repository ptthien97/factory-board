'use strict';
const {McpServer} = require('@modelcontextprotocol/sdk/server/mcp.js');
const {StdioServerTransport} = require('@modelcontextprotocol/sdk/server/stdio.js');
const {schema,save} = require('./task.cjs');

const server = new McpServer({name:'factory-board',version:'1.0.0'});
server.registerTool('report_task',{
  description:'Update a local Factory Board ticket. Reuse project and id. Use short public-safe summaries only. Use verify for work awaiting review; merge requires explicit acceptance and evidence. Does not run Git.',
  inputSchema:schema
}, async input=>{
  try {
    return {content:[{type:'text',text:JSON.stringify(save(input))}]};
  } catch {
    return {isError:true,content:[{type:'text',text:'Update failed. Check the fields, merge evidence and storage permissions.'}]};
  }
});
server.connect(new StdioServerTransport()).catch(()=>{ process.exitCode=1; });
