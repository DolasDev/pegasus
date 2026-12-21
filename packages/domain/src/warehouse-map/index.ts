// Warehouse map: the layout format, its expansion into named positions, and its drawing.
// Plan: plans/in-progress/warehouse-map.md.
export * from './types'
export { expandLayout, normalizeLocationName } from './expand'
export { layoutToShapes } from './shapes'
export type { Shape, ShapeRole, RectShape, LineShape, TextShape, LayoutDrawing } from './shapes'
