// Standalone entry for the render child when running from TypeScript source
// (tests, local dev): `node --import tsx child-entry.ts`. The Lambda instead
// re-executes its own bundle with CHILD_FLAG (lambda-document-render.ts).
import { runChild } from './child'

void runChild()
