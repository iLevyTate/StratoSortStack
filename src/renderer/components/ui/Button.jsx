import React, { memo, useMemo, useRef } from 'react';
import PropTypes from 'prop-types';
import { createLogger } from '../../../shared/logger';

const logger = createLogger('Button');

const VARIANT_TO_CLASS = {
  primary: 'btn-primary',
  secondary: 'btn-secondary',
  success: 'btn-success',
  danger: 'btn-danger',
  warning: 'btn-warning',
  info: 'btn-info',
  ghost: 'btn-ghost',
  outline: 'btn-outline',
  subtle: 'btn-subtle'
};

// Heights 28 / 32 / 36 / 40px, shared with IconButton, Input and Select
// (styles.css, "One height scale for every control"). md is the page action,
// sm a toolbar, xs a control inside a row.
const SIZE_TO_CLASS = {
  xs: 'btn-size-xs',
  sm: 'btn-size-sm',
  md: 'btn-size-md',
  lg: 'btn-size-lg'
};

function extractAccessibleText(node) {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node
      .map((child) => extractAccessibleText(child))
      .filter(Boolean)
      .join(' ')
      .trim();
  }
  if (React.isValidElement(node)) {
    if (node.props?.['aria-hidden'] === true) {
      return '';
    }
    return extractAccessibleText(node.props?.children);
  }
  return '';
}

const Spinner = memo(function Spinner({ className = '' }) {
  return (
    <svg
      className={`animate-spin h-4 w-4 ${className}`}
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
      />
    </svg>
  );
});
Spinner.propTypes = {
  className: PropTypes.string
};

const Button = memo(function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  children,
  type = 'button',
  isLoading = false,
  disabled = false,
  leftIcon = null,
  rightIcon = null,
  'aria-label': ariaLabel,
  ...rest
}) {
  const classes = useMemo(() => {
    const variantClass = VARIANT_TO_CLASS[variant] || VARIANT_TO_CLASS.primary;
    const sizeClass = SIZE_TO_CLASS[size] || SIZE_TO_CLASS.md;
    const stateClass = disabled
      ? 'opacity-50 cursor-not-allowed'
      : isLoading
        ? 'cursor-wait'
        : 'cursor-pointer';
    // Accessibility: Add focus-visible ring for keyboard navigation
    const focusClass =
      'focus-visible:ring-2 focus-visible:ring-stratosort-blue focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary focus-visible:outline-none';
    // `relative` anchors the loading spinner overlay so the button keeps a
    // stable width when toggling isLoading (prevents layout shift / button jump).
    return `${variantClass} ${sizeClass} relative inline-flex items-center justify-center gap-compact ${focusClass} ${stateClass} ${className}`.trim();
  }, [variant, size, disabled, isLoading, className]);

  // Bug #39: Ensure button has accessible label.
  // Extract text from mixed children (e.g., <Icon /> Browse) by filtering string parts.
  const accessibleLabel = useMemo(() => {
    if (ariaLabel) return ariaLabel;
    const text = extractAccessibleText(children);
    if (text) return text;
    return undefined;
  }, [ariaLabel, children]);

  const warnedRef = useRef(false);
  if (process.env.NODE_ENV === 'development' && !accessibleLabel && !warnedRef.current) {
    warnedRef.current = true;
    logger.warn(
      '[Button] Missing accessible label: pass aria-label or string children for screen readers'
    );
  }

  return (
    <button
      type={type}
      className={classes}
      disabled={disabled || isLoading}
      aria-busy={isLoading}
      aria-disabled={disabled || isLoading}
      aria-label={accessibleLabel}
      {...rest}
    >
      {isLoading && (
        <span className="absolute inset-0 flex items-center justify-center" aria-hidden="true">
          <Spinner className="button-icon" />
        </span>
      )}
      <span
        className={`inline-flex items-center justify-center gap-compact ${isLoading ? 'invisible' : ''}`}
      >
        {leftIcon && (
          <span className="button-icon" aria-hidden="true">
            {leftIcon}
          </span>
        )}
        {children}
        {rightIcon && (
          <span className="button-icon" aria-hidden="true">
            {rightIcon}
          </span>
        )}
      </span>
    </button>
  );
});

export default Button;

Button.propTypes = {
  variant: PropTypes.oneOf([
    'primary',
    'secondary',
    'success',
    'danger',
    'warning',
    'info',
    'ghost',
    'outline',
    'subtle'
  ]),
  size: PropTypes.oneOf(['xs', 'sm', 'md', 'lg']),
  className: PropTypes.string,
  children: PropTypes.node,
  type: PropTypes.string,
  isLoading: PropTypes.bool,
  disabled: PropTypes.bool,
  leftIcon: PropTypes.node,
  rightIcon: PropTypes.node,
  'aria-label': PropTypes.string
};
