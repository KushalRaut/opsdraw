import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The package is described in several places that must agree: package.json (npm), server.json
// (MCP Registry), .claude-plugin/plugin.json (Claude Code plugin) and the skill that teaches the
// tools. These tests catch the version bump or tool rename that updates one and not the others.

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file: string) => readFileSync(path.join(pkgDir, file), 'utf8');
const json = (file: string) => JSON.parse(read(file));

const pkg = json('package.json');
const server = json('server.json');
const plugin = json('.claude-plugin/plugin.json');
const marketplace = json('../../.claude-plugin/marketplace.json');
const skill = read('skills/architecture-diagram/SKILL.md');

/** Tool names as registered in src/index.ts. */
const toolNames = [...read('src/index.ts').matchAll(/registerTool\(\s*'([a-z_]+)'/g)].map(
  (m) => m[1]!,
);

describe('package manifests', () => {
  it('registers 16 tools', () => {
    expect(toolNames).toHaveLength(16);
  });

  it('use one version everywhere', () => {
    expect(server.version).toBe(pkg.version);
    expect(server.packages[0].version).toBe(pkg.version);
    expect(plugin.version).toBe(pkg.version);
  });

  it('agree on the registry name and npm package', () => {
    expect(pkg.mcpName).toBe(server.name);
    expect(server.name).toMatch(/^io\.github\.eran132\//);
    expect(server.packages[0]).toMatchObject({
      registryType: 'npm',
      identifier: pkg.name,
      transport: { type: 'stdio' },
    });
    expect(server.description.length).toBeLessThanOrEqual(100);
  });

  it('ship the skill with the npm package', () => {
    expect(pkg.files).toContain('skills');
  });

  it('install the plugin under the same name as the marketplace entry', () => {
    expect(marketplace.plugins.map((p: { name: string }) => p.name)).toContain(plugin.name);
    expect(marketplace.plugins[0].source).toBe('./packages/mcp');
    const mcp = json('.mcp.json');
    expect(mcp.mcpServers.opsdraw.args).toEqual(['-y', pkg.name]);
  });
});

describe('architecture-diagram skill', () => {
  it('has the frontmatter Claude needs', () => {
    expect(skill).toMatch(/^---\nname: architecture-diagram\ndescription: .+\n/);
  });

  it('mentions every tool, and no tool that does not exist', () => {
    for (const name of toolNames) {
      expect(skill, `tool ${name} is not mentioned`).toMatch(new RegExp(`\`${name}\``));
    }
    // Anything that looks like a snake_case tool call in backticks must be a real tool.
    const mentioned = [...skill.matchAll(/`([a-z]+_[a-z_]+)`/g)].map((m) => m[1]!);
    const known = new Set([...toolNames, 'architecture_beta', 'order_api']);
    for (const name of mentioned) {
      expect(known.has(name), `"${name}" looks like a tool but is not one`).toBe(true);
    }
  });
});
