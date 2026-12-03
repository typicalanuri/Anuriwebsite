/**
 * Loads instruction files ("skills") from agents/skills/<name>/SKILL.md.
 * A skill is plain Markdown with a small frontmatter header; HTML comments are
 * notes for the person editing it and are removed before Claude reads it.
 *
 * On Netlify the files ship with the functions through `included_files` in
 * netlify.toml, and functions run from the site's base directory, so the path
 * is resolved from the working directory both locally and when deployed.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Skill {
  name: string
  description: string
  /** Instructions for Claude, with HTML comments removed. */
  body: string
  /** Short hash of the body, recorded in eval reports to tell versions apart. */
  version: string
}

const cache = new Map<string, Skill>()

export const skillPath = (name: string) => join(process.cwd(), 'agents', 'skills', name, 'SKILL.md')

export function parseSkill(source: string): Skill {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(source)
  if (!match) throw new Error('SKILL.md must start with a --- frontmatter block')
  const field = (key: string) => new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(match[1])?.[1].trim() ?? ''
  const body = match[2]
    .replace(/<!--[\s\S]*?-->/g, '')
    // Drop list items left empty in the template.
    .replace(/^\s*-\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!field('name')) throw new Error('SKILL.md frontmatter needs a name')
  return {
    name: field('name'),
    description: field('description'),
    body,
    version: createHash('sha256').update(body).digest('hex').slice(0, 8),
  }
}

export function loadSkill(name: string): Skill {
  let skill = cache.get(name)
  if (!skill) {
    skill = parseSkill(readFileSync(skillPath(name), 'utf8'))
    cache.set(name, skill)
  }
  return skill
}

/** True when the skill file can be read and parsed (reported by /api/healthz). */
export function skillAvailable(name: string): boolean {
  try {
    loadSkill(name)
    return true
  } catch {
    return false
  }
}
