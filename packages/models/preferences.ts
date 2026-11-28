/**
 * 模型使用偏好契约：各类别用哪个模型 + 该类别的全局默认参数。
 *
 * 两个维度互相正交：
 *   - defaults：使用选择，随时可在同类模型间切换；
 *   - params：类别级默认参数，与选中哪个模型无关，切换模型不会改变出图规格。
 * 默认值都引用 ModelDef.id，不引用上游 modelId——聚合厂商允许同名模型。
 */

import type { ModelParams } from './params.ts'
import type { ModelCategory, ModelRef } from './types.ts'

export interface ModelPreferences {
  /** 各类别的默认模型；缺失时由读取方回退到该类别首个模型。 */
  defaults: Partial<Record<ModelCategory, ModelRef>>
  /** 各类别的默认调用参数；对同类全部模型生效。 */
  params: ModelParams
}