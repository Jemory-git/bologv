/**
 * 类别级默认调用参数：对同一类别的所有模型生效。
 *
 * 与「默认模型」正交：切换默认模型不会改变参数，
 * 因为它描述的是「这一类生成默认怎么调」，而不是某个模型的个性。
 * 字段按类别出现，未定义的类别表示全部交给协议默认值。
 */

/** 图片生成的默认参数；对全部图片模型生效。 */
export interface ImageParams {
  /** 默认输出尺寸（像素）。 */
  size?: { width: number; height: number }
  /** 默认是否添加水印。 */
  watermark?: boolean
}

/** 类别级默认参数集合；字段按类别出现。 */
export interface ModelParams {
  /** 图片类别使用。 */
  image?: ImageParams
}