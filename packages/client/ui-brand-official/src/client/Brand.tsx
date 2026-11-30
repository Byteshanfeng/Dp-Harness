import { BrandWordmark, FishLogo } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HeroBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import turingMarkUrl from './assets/turing-mark.svg'

/**
 * Render the official mark with the presentation requested by its host surface.
 * @param props - Host-supplied mark presentation.
 * @returns the official whale mark.
 */
export function OfficialBrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return <FishLogo size={size} />
}

/**
 * Render the official name artwork without its independently slotted mark.
 * @returns the official name wordmark.
 */
export function OfficialBrandName() {
  return <BrandWordmark includeMark={false} />
}

/**
 * 渲染图灵 Harness 的本地构建标识。
 * @param props - 侧栏或首页请求的尺寸与样式。
 * @returns 深色圆底与浅蓝原子轨道组成的品牌图形。
 */
export function TuringBrandMark({ size, className }: HeroBrandMarkOwnerProps) {
  return (
    <img src={turingMarkUrl} width={size} height={size} className={className} alt="" aria-hidden="true" />
  )
}
