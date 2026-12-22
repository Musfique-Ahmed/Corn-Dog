/**
 * The TrustCal mark: a T inside citation brackets, the way the app cites
 * the source behind every claim.
 *
 * It draws in `currentColor`, so the tile around it sets both colours.
 * `client/public/favicon.svg` repeats this path, because a favicon cannot
 * import a component; `tests/client/logo.test.ts` keeps the two in step.
 */
export const LOGO_PATH = 'M9 5H5V27H9M23 5H27V27H23M11 11.5H21M16 11.5V22';

export function LogoMark({ size }: { size: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth={3.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={LOGO_PATH} />
    </svg>
  );
}
