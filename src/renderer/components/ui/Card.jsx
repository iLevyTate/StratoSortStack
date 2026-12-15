import React, { memo, useMemo } from 'react';
import PropTypes from 'prop-types';

// Padding comes from the card-pad classes (styles.css), which a caller's own
// padding utility overrides: className="p-0" means no padding.
const VARIANT_TO_CLASS = {
  default: 'surface-card card-pad',
  static: 'surface-card card-pad hover:shadow-sm',
  compact: 'surface-card card-pad-compact',
  elevated: 'surface-card shadow-lg border-border-strong/60 card-pad',
  hero: 'glass-panel rounded-2xl shadow-2xl border border-border-soft/90 card-pad-hero',
  success:
    'bg-gradient-to-br from-success-muted to-success-muted/90 border border-stratosort-success/30 rounded-card card-pad shadow-sm',
  error:
    'bg-gradient-to-br from-danger-muted to-danger-muted/90 border border-stratosort-danger/30 rounded-card card-pad shadow-sm',
  warning:
    'bg-gradient-to-br from-warning-muted to-warning-muted/90 border border-stratosort-warning/30 rounded-card card-pad shadow-sm',
  interactive: 'surface-card card-pad cursor-pointer'
};

const Card = memo(function Card({
  as: Component = 'div',
  variant = 'default',
  className = '',
  children,
  ...rest
}) {
  const classes = useMemo(() => {
    const variantClass = VARIANT_TO_CLASS[variant] || VARIANT_TO_CLASS.default;
    return `${variantClass} ${className}`.trim();
  }, [variant, className]);

  return (
    <Component className={classes} {...rest}>
      {children}
    </Component>
  );
});

export default Card;

Card.propTypes = {
  as: PropTypes.elementType,
  variant: PropTypes.oneOf([
    'default',
    'static',
    'compact',
    'elevated',
    'hero',
    'success',
    'error',
    'warning',
    'interactive'
  ]),
  className: PropTypes.string,
  children: PropTypes.node
};
