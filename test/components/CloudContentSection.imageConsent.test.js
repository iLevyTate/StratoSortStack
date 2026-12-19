/**
 * @jest-environment jsdom
 */
'use strict';

// "Send images to cloud AI": the switch that lets still images leave the
// machine. The consent text that named video frames (version 2) promised the
// pixels of still images stay here, so turning images on asks for the current
// text first, even from a user who already accepted the frame text.

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import CloudContentSection from '../../src/renderer/components/settings/CloudContentSection';
import aiProviderReducer from '../../src/renderer/store/slices/aiProviderSlice';

const FRAME_CONSENT = { acknowledgedCloudAt: '2026-01-01T00:00:00.000Z', version: 2 };
const IMAGE_CONSENT = { acknowledgedCloudAt: '2026-01-01T00:00:00.000Z', version: 3 };
const CLOUD_ROUTING = { default: 'anthropic', perOperation: {}, perFolder: {} };

beforeEach(() => {
  window.localStorage.clear();
  window.electronAPI = {
    system: { getRecommendedConcurrency: jest.fn(async () => ({ maxConcurrent: 1 })) },
    aiProvider: {
      acknowledgeCloud: jest.fn(async () => ({
        success: true,
        status: {
          providers: [],
          consent: { ...IMAGE_CONSENT, acknowledgedCloudAt: '2026-02-02T00:00:00.000Z' }
        }
      }))
    }
  };
});

function renderSection({ routing, consent }) {
  const store = configureStore({
    reducer: { aiProvider: aiProviderReducer },
    preloadedState: {
      aiProvider: {
        ...aiProviderReducer(undefined, { type: '@@init' }),
        settings: { providers: {}, routing, consent }
      }
    }
  });
  const latest = { settings: { sendImagesToCloud: false } };
  function Harness() {
    const [settings, setSettings] = React.useState(latest.settings);
    latest.settings = settings;
    return <CloudContentSection settings={settings} setSettings={setSettings} />;
  }
  render(
    <Provider store={store}>
      <Harness />
    </Provider>
  );
  return latest;
}

const imageSwitch = () => screen.getByRole('switch', { name: /send images to cloud ai/i });

describe('CloudContentSection — still images and cloud consent', () => {
  test('with local analysis, consent does not name a provider the user never chose', () => {
    renderSection({ routing: { default: 'local', perFolder: {} }, consent: {} });

    fireEvent.click(imageSwitch());
    const dialog = screen.getByRole('dialog');
    expect(dialog).not.toHaveTextContent(/Anthropic Claude/);
    expect(dialog).toHaveTextContent(/analysis stays local/i);
    expect(dialog).toHaveTextContent(/Send images to cloud AI/);
    fireEvent.click(screen.getByRole('button', { name: 'Keep local' }));
    expect(window.electronAPI.aiProvider.acknowledgeCloud).not.toHaveBeenCalled();
  });

  test('with consent to the frame text only, turning images on asks first', async () => {
    const latest = renderSection({ routing: CLOUD_ROUTING, consent: FRAME_CONSENT });

    fireEvent.click(imageSwitch());
    expect(screen.getByTestId('cloud-ai-consent-modal')).toBeInTheDocument();
    expect(latest.settings.sendImagesToCloud).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Enable cloud AI' }));
    await waitFor(() => expect(latest.settings.sendImagesToCloud).toBe(true));
    expect(window.electronAPI.aiProvider.acknowledgeCloud).toHaveBeenCalledTimes(1);
  });

  test('declining leaves images on this computer', () => {
    const latest = renderSection({ routing: CLOUD_ROUTING, consent: FRAME_CONSENT });

    fireEvent.click(imageSwitch());
    fireEvent.click(screen.getByRole('button', { name: 'Keep local' }));
    expect(latest.settings.sendImagesToCloud).toBe(false);
  });

  test('with consent that already names images, the switch applies at once', () => {
    const latest = renderSection({ routing: CLOUD_ROUTING, consent: IMAGE_CONSENT });

    fireEvent.click(imageSwitch());
    expect(screen.queryByTestId('cloud-ai-consent-modal')).not.toBeInTheDocument();
    expect(latest.settings.sendImagesToCloud).toBe(true);
  });

  test('the description says images stay here while it is off', () => {
    renderSection({ routing: { default: 'local', perFolder: {} }, consent: {} });
    expect(
      screen.getByText(/the pixels of your images stay on this computer/i)
    ).toBeInTheDocument();
  });
});
