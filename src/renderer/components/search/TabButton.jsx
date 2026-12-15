import React from 'react';
import PropTypes from 'prop-types';
import { Button } from '../ui';

/**
 * One tab of the Knowledge OS tab list (WAI-ARIA tabs: role="tab",
 * aria-selected, and only the selected tab in the Tab order; the arrow keys
 * move between tabs, handled by the tablist). The selected tab is a quiet
 * raised chip, not a gradient primary button.
 */
function TabButton({ value, active, onClick, icon: Icon, label, tooltip }) {
  return (
    <Button
      type="button"
      role="tab"
      id={`knowledge-os-tab-${value}`}
      aria-selected={active}
      aria-controls="knowledge-os-panel"
      tabIndex={active ? 0 : -1}
      data-tab={value}
      onClick={onClick}
      variant={active ? 'secondary' : 'ghost'}
      size="sm"
      leftIcon={<Icon className="w-4 h-4" />}
      className={`rounded-lg ${
        active
          ? 'text-stratosort-blue border-stratosort-blue/35'
          : 'text-system-gray-500 hover:text-system-gray-800'
      }`}
      title={tooltip}
    >
      {label}
    </Button>
  );
}

TabButton.propTypes = {
  value: PropTypes.string.isRequired,
  active: PropTypes.bool.isRequired,
  onClick: PropTypes.func.isRequired,
  icon: PropTypes.elementType.isRequired,
  label: PropTypes.string.isRequired,
  tooltip: PropTypes.string
};
TabButton.displayName = 'TabButton';

/**
 * Arrow keys, Home and End move between tabs and select the one they land on
 * (automatic activation: every Knowledge OS view is cheap to switch to).
 * @param {React.KeyboardEvent<HTMLElement>} event
 */
export function handleTabListKeyDown(event) {
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
  if (!keys.includes(event.key)) return;
  const tabs = Array.from(event.currentTarget.querySelectorAll('[role="tab"]'));
  const current = tabs.indexOf(/** @type {Element} */ (document.activeElement));
  if (current < 0) return;
  event.preventDefault();
  let next = current;
  if (event.key === 'ArrowRight') next = (current + 1) % tabs.length;
  if (event.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
  if (event.key === 'Home') next = 0;
  if (event.key === 'End') next = tabs.length - 1;
  const target = /** @type {HTMLElement} */ (tabs[next]);
  target.focus();
  target.click();
}

export default TabButton;
