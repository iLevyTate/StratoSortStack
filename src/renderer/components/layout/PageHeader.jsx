import React from 'react';
import PropTypes from 'prop-types';
import Stack from './Stack';
import { Heading, Text } from '../ui/Typography';

/**
 * The header every guided phase opens with: the page title (the screen's one
 * h1, at the 30px page-title size the dashboard also uses) and a one-line
 * lead. Anything after the lead (a background-analysis status) goes in
 * children.
 */
function PageHeader({ title, subtitle, children = null }) {
  return (
    <Stack className="text-center flex-shrink-0" gap="compact">
      <Heading as="h1" variant="h2">
        {title}
      </Heading>
      {subtitle ? (
        <Text variant="lead" className="max-w-xl mx-auto">
          {subtitle}
        </Text>
      ) : null}
      {children}
    </Stack>
  );
}

PageHeader.propTypes = {
  title: PropTypes.node.isRequired,
  subtitle: PropTypes.node,
  children: PropTypes.node
};

export default PageHeader;
