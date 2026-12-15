import React, { useCallback, useState } from 'react';
import PropTypes from 'prop-types';
import Switch from '../ui/Switch';
import SettingRow from './SettingRow';
import SettingsCard from './SettingsCard';
import CloudAIConsentModal, { hasAcknowledgedCloudAI } from '../common/CloudAIConsentModal';
import { useAppSelector } from '../../store/hooks';
import { DEFAULT_SETTINGS } from '../../../shared/defaultSettings';
import {
  IMAGE_CONSENT_VERSION,
  isCloudProviderId,
  resolveOperationProviderId
} from '../../../shared/aiProviderRouting';

/**
 * The cloud provider that video analysis could send frames to: the Analysis
 * provider when it is a cloud one, else the first override of a smart folder
 * that still exists and uses one. Null when every analysis stays local.
 *
 * Deleting a smart folder leaves its override in settings; such an override
 * can never route a file, so it must not make the keyframe switch ask for
 * cloud consent.
 * @param {any} aiSettings
 * @param {any[] | null | undefined} smartFolders
 * @returns {string | null}
 */
export function cloudAnalysisProviderOf(aiSettings, smartFolders) {
  const analyze = resolveOperationProviderId(aiSettings, 'analyze');
  if (isCloudProviderId(analyze)) return analyze;
  const liveIds = new Set(
    (Array.isArray(smartFolders) ? smartFolders : [])
      .map((folder) => (folder?.id == null ? null : String(folder.id)))
      .filter(Boolean)
  );
  const overrides = Object.entries(aiSettings?.routing?.perFolder || {});
  const live = overrides.find(([folderId, id]) => liveIds.has(folderId) && isCloudProviderId(id));
  return live ? live[1] : null;
}

/**
 * What a cloud Analysis provider receives beyond document text: video frames
 * and still images. Kept next to the AI Provider card, in Simple mode too,
 * because each switch decides what leaves this computer.
 */
function CloudContentSection({ settings, setSettings }) {
  const cloudAnalysisProvider = useAppSelector((s) =>
    cloudAnalysisProviderOf(s.aiProvider?.settings, s.files?.smartFolders)
  );
  const consentCurrent = useAppSelector((s) => hasAcknowledgedCloudAI(s));
  // Cloud provider awaiting the user's answer before frames may be sent.
  const [pendingFrameConsent, setPendingFrameConsent] = useState(null);
  // Consent to the text that names still images (version 3 and later).
  const imageConsentCurrent = useAppSelector((s) =>
    hasAcknowledgedCloudAI(s, IMAGE_CONSENT_VERSION)
  );
  // Provider named in the consent dialog before images may be sent.
  const [pendingImageConsent, setPendingImageConsent] = useState(null);

  const updateSetting = useCallback(
    (key, value) => {
      setSettings((prev) => ({ ...prev, [key]: value }));
    },
    [setSettings]
  );

  const captionVideoKeyframes =
    (settings.captionVideoKeyframes ?? DEFAULT_SETTINGS.captionVideoKeyframes) === true;

  // Turning keyframes on while Analysis uses a cloud provider lets frames
  // leave the machine. A user whose consent predates frames sees the current
  // consent text first; "Keep local" leaves the setting off.
  const handleKeyframeToggle = (checked) => {
    if (checked === true && cloudAnalysisProvider && !consentCurrent) {
      setPendingFrameConsent(cloudAnalysisProvider);
      return;
    }
    updateSetting('captionVideoKeyframes', checked === true);
  };

  const sendImagesToCloud =
    (settings.sendImagesToCloud ?? DEFAULT_SETTINGS.sendImagesToCloud) === true;

  // Turning images on asks for the consent text that names them whenever the
  // stored consent predates it, even with Analysis local today: the earlier
  // text promised that image pixels stay here. The main process checks the
  // same consent again before any image is sent.
  const handleImageToggle = (checked) => {
    if (checked === true && !imageConsentCurrent) {
      setPendingImageConsent(cloudAnalysisProvider || 'anthropic');
      return;
    }
    updateSetting('sendImagesToCloud', checked === true);
  };

  return (
    <SettingsCard
      title="Sent to cloud AI"
      description={
        cloudAnalysisProvider
          ? 'Besides document text and audio transcripts, what a cloud Analysis provider receives.'
          : 'Analysis runs on Local Llama, so nothing below leaves this computer until Analysis uses a cloud provider.'
      }
    >
      <SettingRow
        label="Describe video keyframes"
        description={
          captionVideoKeyframes
            ? 'On: each video also gets scene-change frames. If Analysis uses a cloud provider, up to four frames are sent to it with the transcript; otherwise the local vision model describes up to 6 of them (often 30 to 90 seconds on CPU).'
            : 'Off: videos are analyzed from their audio transcript only; no frames are extracted or sent anywhere. Turn on to add what is on screen, at the cost of ffmpeg scene detection plus local vision calls, or up to four frames sent to a cloud Analysis provider.'
        }
      >
        <Switch
          checked={captionVideoKeyframes}
          onChange={handleKeyframeToggle}
          aria-label="Toggle video keyframe descriptions"
        />
      </SettingRow>

      <SettingRow
        label="Send images to cloud AI"
        description={
          sendImagesToCloud
            ? 'On: when Analysis uses a cloud provider, each image is sent to it instead of the local vision model. Faster on smaller GPUs, and billed per image. If the cloud call fails, the local model analyzes the image.'
            : 'Off: images are analyzed by the local vision model, and the pixels of your images stay on this computer.'
        }
      >
        <Switch
          checked={sendImagesToCloud}
          onChange={handleImageToggle}
          aria-label="Send images to cloud AI"
        />
      </SettingRow>

      {pendingImageConsent && (
        <CloudAIConsentModal
          provider={pendingImageConsent}
          onAccept={() => {
            setPendingImageConsent(null);
            updateSetting('sendImagesToCloud', true);
          }}
          onDecline={() => setPendingImageConsent(null)}
        />
      )}

      {pendingFrameConsent && (
        <CloudAIConsentModal
          provider={pendingFrameConsent}
          onAccept={() => {
            setPendingFrameConsent(null);
            updateSetting('captionVideoKeyframes', true);
          }}
          onDecline={() => setPendingFrameConsent(null)}
        />
      )}
    </SettingsCard>
  );
}

CloudContentSection.propTypes = {
  settings: PropTypes.object.isRequired,
  setSettings: PropTypes.func.isRequired
};

export default CloudContentSection;
