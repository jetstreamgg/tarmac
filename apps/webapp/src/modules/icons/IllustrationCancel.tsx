import { Icon, IconProps } from './Icon';

const GRADIENTS = {
  error: ['#FFD2B9', '#FF6D6D'],
  light: ['#FCFBFD', '#EAD0F7']
} as const;

/** Figma illustration-40/cancel, in its red and its on-image white gradient. */
export const IllustrationCancel = ({
  tone = 'error',
  ...props
}: IconProps & { tone?: keyof typeof GRADIENTS }) => {
  const gradientId = `paint0_linear_ill_cancel_${tone}`;
  const [from, to] = GRADIENTS[tone];
  return (
    <Icon {...props} viewBox="0 0 20 20" fill="none">
      <path
        d="M10.0004 2.00007C5.58863 2.00007 2.00043 5.58827 2.00043 10.0001C2.00043 14.4119 5.58863 18.0001 10.0004 18.0001C14.4122 18.0001 18.0004 14.4119 18.0004 10.0001C18.0004 5.58827 14.4122 2.00007 10.0004 2.00007ZM10.0004 15.7603C6.82463 15.7603 4.24023 13.1759 4.24023 10.0001C4.24023 8.84617 4.57617 7.74387 5.21211 6.79767L13.2043 14.7899C12.2582 15.4258 11.1567 15.7617 10.0019 15.7617L10.0004 15.7603ZM14.7886 13.2025L6.79803 5.21187C7.74413 4.57593 8.84563 4.23999 10.0004 4.23999C13.1762 4.23999 15.7606 6.82439 15.7606 10.0002C15.7606 11.1541 15.4246 12.2563 14.7886 13.2025Z"
        fill={`url(#${gradientId})`}
      />
      <defs>
        <linearGradient
          id={gradientId}
          x1="10.0004"
          y1="2.00007"
          x2="10.0004"
          y2="18.0001"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor={from} />
          <stop offset="1" stopColor={to} />
        </linearGradient>
      </defs>
    </Icon>
  );
};
