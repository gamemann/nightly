import { readdir } from 'node:fs/promises'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

const server = new McpServer({ name: 'nightly-workspace', version: '1.0.0' })
server.registerTool('files', { description: 'List files in the worker workspace' }, async () => {
    const entries = await readdir(process.cwd(), { withFileTypes: true })
    const names = entries
        .filter((entry) => !entry.name.startsWith('.'))
        .map((entry) => entry.name + (entry.isDirectory() ? '/' : ''))
    return { content: [{ type: 'text', text: names.join('\n') || 'Empty workspace' }] }
})
await server.connect(new StdioServerTransport())
