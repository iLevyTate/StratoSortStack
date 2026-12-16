import React from 'react';
import PropTypes from 'prop-types';
import Card from '../ui/Card';
import { Heading } from '../ui/Typography';
import SettingDescription from './SettingDescription';

/**
 * Consistent settings section card wrapper.
 * Ensures all settings cards share the same structure, spacing, and typography.
 */
function SettingsCard({
  title,
  description,
  headerAction,
  children,
  className = '',
  headingAs = 'h4',
  ...rest
}) {
  return (
    <Card
      variant="default"
      className={`settings-card rounded-2xl space-y-5 border border-border-soft/70 bg-system-gray-100/80 shadow-sm ${className}`.trim()}
      {...rest}
    >
      <div className="flex flex-col gap-compact sm:flex-row sm:items-start sm:justify-between sm:gap-default">
        <div className="min-w-0">
          {/* The card title outranks the rows inside it (16px semibold over
              14px labels). Nested cards sit below the section heading. */}
          <Heading as={headingAs} variant="h6" className="font-semibold tracking-tight">
            {title}
          </Heading>
          <SettingDescription variant="tiny" className="text-system-gray-500 mt-1 leading-relaxed">
            {description}
          </SettingDescription>
        </div>
        {headerAction && (
          <div className="flex flex-shrink-0 items-center gap-compact">{headerAction}</div>
        )}
      </div>
      {children}
    </Card>
  );
}

SettingsCard.propTypes = {
  title: PropTypes.string.isRequired,
  description: PropTypes.string.isRequired,
  headerAction: PropTypes.node,
  children: PropTypes.node.isRequired,
  className: PropTypes.string,
  headingAs: PropTypes.oneOf(['h3', 'h4']),
  id: PropTypes.string
};

export default SettingsCard;
