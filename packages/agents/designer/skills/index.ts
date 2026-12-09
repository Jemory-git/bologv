/**
 * designer 私有的内置 skill 源：仅 designer 可见。
 * 每个 skill 是一个目录（<name>/SKILL.md），本文件只收集来源。
 */
import brandVi from './brand-vi/SKILL.md'
import imagePostprocess from './image-postprocess/SKILL.md'
import poster from './poster/SKILL.md'
import socialMedia from './social-media/SKILL.md'
import uiDesign from './ui-design/SKILL.md'
import videoEdit from './video-edit/SKILL.md'

/** designer 私有内置 skill 源文本；挂在 designerAgent.skillSources 上，由组合根聚合。 */
export const designerSkillSources: readonly string[] = [
  brandVi,
  poster,
  socialMedia,
  uiDesign,
  imagePostprocess,
  videoEdit,
]
