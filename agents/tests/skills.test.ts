import { describe, expect, it } from 'vitest'
import { draftSystemPrompt, reviewSystemPrompt } from '../graphs/quotes/prompts.ts'
import { loadSkill, parseSkill, skillAvailable } from '../skills/load-skill.ts'

describe('skills', () => {
  it('parses frontmatter and removes editor comments and empty list items', () => {
    const skill = parseSkill('---\nname: demo\ndescription: A demo.\n---\n# Title\n<!-- note for the editor -->\n\n-\n- Keep this line\n')
    expect(skill).toMatchObject({ name: 'demo', description: 'A demo.', body: '# Title\n\n- Keep this line' })
    expect(skill.version).toMatch(/^[0-9a-f]{8}$/)
  })

  it('rejects a file without frontmatter', () => {
    expect(() => parseSkill('# No header')).toThrow(/frontmatter/)
  })

  it('loads the daily-quote guide that ships with the functions', () => {
    const skill = loadSkill('daily-quote')
    expect(skill.name).toBe('daily-quote')
    expect(skill.body).toContain('wellness is not a luxury')
    expect(skill.body).not.toContain('<!--')
    expect(skillAvailable('no-such-skill')).toBe(false)
  })

  it('puts the guide into both the writer and the reviewer prompts', () => {
    const guide = loadSkill('daily-quote').body
    expect(draftSystemPrompt(guide)).toContain(guide)
    expect(reviewSystemPrompt(guide)).toContain(guide)
    expect(draftSystemPrompt(guide)).toMatch(/At most 25 words/)
  })
})
