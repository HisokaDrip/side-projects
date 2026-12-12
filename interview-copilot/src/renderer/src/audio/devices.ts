export interface InputDevice {
  id: string;
  label: string;
}

export async function listInputDevices(unlockLabels: boolean): Promise<InputDevice[]> {
  if (unlockLabels) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    for (const track of stream.getTracks()) track.stop();
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((device) => device.kind === 'audioinput' && device.deviceId !== 'communications')
    .map((device, index) => ({
      id: device.deviceId,
      label: device.label || (device.deviceId === 'default' ? 'Default input device' : `Audio input ${index + 1}`)
    }));
}

export function hasHiddenLabels(devices: readonly InputDevice[]): boolean {
  return devices.some((device) => device.label.startsWith('Audio input '));
}
