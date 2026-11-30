/** Bundled skills for the Architecture Desktop composition. */
import type { Context } from '@deepseek-ai/cordis'

/** Cordis plugin identity. */
export declare const name: string
/** Required Host services. */
export declare const inject: string[]
/**
 * Register packaged webpage skills.
 * @param ctx - Host skill registry context.
 */
export declare function apply(ctx: Context): void
