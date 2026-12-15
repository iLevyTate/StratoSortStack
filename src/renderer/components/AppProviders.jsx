import React from 'react';
import PropTypes from 'prop-types';
import { MotionConfig } from 'framer-motion';
import { NotificationProvider } from '../contexts/NotificationContext';
import { FloatingSearchProvider } from '../contexts/FloatingSearchContext';
import { UndoRedoProvider } from './UndoRedoSystem';

function AppProviders({ children }) {
  // reducedMotion="user": every framer-motion animation follows the OS
  // "reduce motion" setting. Before, each component had to opt in, and
  // several did not; the CSS side already did this globally.
  return (
    <MotionConfig reducedMotion="user">
      <NotificationProvider>
        <FloatingSearchProvider>
          <UndoRedoProvider>{children}</UndoRedoProvider>
        </FloatingSearchProvider>
      </NotificationProvider>
    </MotionConfig>
  );
}

AppProviders.propTypes = {
  children: PropTypes.node.isRequired
};

export default AppProviders;
