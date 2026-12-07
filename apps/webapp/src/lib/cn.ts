import { type ClassNameValue, extendTailwindMerge } from 'tailwind-merge';

// tailwind-merge 3.7.1 stopped treating a font size (`text-sm`) as overriding an
// earlier `leading-*`. The app's styles were written against the old behavior:
// base classes such as `leading-normal text-base` rely on a later size class
// dropping the line height, so the size's own line height applies. Keep that
// conflict so line heights stay as designed.
const twMerge = extendTailwindMerge({
  extend: {
    conflictingClassGroups: {
      'font-size': ['leading']
    }
  }
});

// Canonical className combiner (tailwind-merge); `@/lib/utils` re-exports it.
// Dependency-free so any layer can share one `cn` without pulling in
// app-level modules. Takes strings, falsy values and nested arrays — no
// clsx-style `{ class: condition }` objects.
export function cn(...inputs: ClassNameValue[]) {
  return twMerge(inputs);
}
