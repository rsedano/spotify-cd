// The source of the native helper that lists and switches this Mac's sound outputs (Bluetooth,
// AirPlay, HDMI, USB and the built-in speakers). The worker compiles it once with Apple's Command
// Line Tools (see src/audio.ts), like the music wave's helper.
export const OUTPUT_SOURCE = String.raw`// Lists and switches this Mac's sound outputs. Commands, each answering one JSON line:
//   list       the outputs macOS offers now: built-in speakers, Bluetooth, HDMI, USB
//   current    the one macOS plays through now, in a list of one
//   bluetooth  paired Bluetooth audio devices that are not connected
//   airplay    AirPlay speakers and TVs on the network (macOS lets only its own Sound settings
//              and Control Center switch to them)
//   select ID  makes an output the Mac's sound output, connecting a Bluetooth device first
import CoreAudio
import Foundation
import IOBluetooth

struct Output: Codable {
  let id: String
  let name: String
  let kind: String
  let active: Bool
  let connected: Bool
}

func answer<T: Encodable>(_ value: T) -> Never {
  let data = try! JSONEncoder().encode(value)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
  exit(0)
}

func failWith(_ message: String) -> Never {
  answer(["error": message])
}

func address(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}

func readArray<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal, _ type: T.Type) -> [T] {
  var where_ = address(selector, scope)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(object, &where_, 0, nil, &size) == noErr, size > 0 else { return [] }
  let count = Int(size) / MemoryLayout<T>.stride
  let buffer = UnsafeMutablePointer<T>.allocate(capacity: count)
  defer { buffer.deallocate() }
  guard AudioObjectGetPropertyData(object, &where_, 0, nil, &size, buffer) == noErr else { return [] }
  return Array(UnsafeBufferPointer(start: buffer, count: count))
}

func readValue<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal, _ initial: T) -> T? {
  var where_ = address(selector, scope)
  var value = initial
  var size = UInt32(MemoryLayout<T>.size)
  return AudioObjectGetPropertyData(object, &where_, 0, nil, &size, &value) == noErr ? value : nil
}

func readString(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
  var where_ = address(selector)
  var value: Unmanaged<CFString>?
  var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
  guard AudioObjectGetPropertyData(object, &where_, 0, nil, &size, &value) == noErr, let text = value else { return nil }
  return text.takeRetainedValue() as String
}

func kind(_ transport: UInt32) -> String? {
  switch transport {
  case kAudioDeviceTransportTypeBuiltIn: return "builtin"
  case kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE: return "bluetooth"
  case kAudioDeviceTransportTypeAirPlay: return "airplay"
  case kAudioDeviceTransportTypeHDMI, kAudioDeviceTransportTypeDisplayPort: return "display"
  case kAudioDeviceTransportTypeUSB, kAudioDeviceTransportTypeFireWire, kAudioDeviceTransportTypeThunderbolt, kAudioDeviceTransportTypePCI: return "wired"
  default: return nil  // Virtual and aggregate devices, such as meeting apps' drivers.
  }
}

struct Device {
  let id: AudioObjectID
  let uid: String
  let name: String
  let kind: String
}

func outputDevices() -> [Device] {
  readArray(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal, AudioObjectID.self)
    .compactMap { device in
      guard !readArray(device, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput, AudioStreamID.self).isEmpty,
        let transport = readValue(device, kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal, UInt32(0)),
        let kind = kind(transport),
        let uid = readString(device, kAudioDevicePropertyDeviceUID),
        let name = readString(device, kAudioObjectPropertyName)
      else { return nil }
      return Device(id: device, uid: uid, name: name, kind: kind)
    }
}

func defaultOutput() -> AudioObjectID {
  readValue(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal, AudioObjectID(0)) ?? 0
}

func list() -> [Output] {
  let current = defaultOutput()
  return outputDevices().map {
    Output(id: "ca:\($0.uid)", name: $0.name, kind: $0.kind, active: $0.id == current, connected: true)
  }
}

final class AirPlayFinder: NSObject, NetServiceBrowserDelegate {
  var names: [String] = []
  func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
    if !names.contains(service.name) { names.append(service.name) }
  }
}

func airplay() -> [Output] {
  let finder = AirPlayFinder()
  let browser = NetServiceBrowser()
  browser.delegate = finder
  browser.searchForServices(ofType: "_airplay._tcp.", inDomain: "local.")
  RunLoop.main.run(until: Date().addingTimeInterval(1.5))
  browser.stop()
  // Other Macs and iPhones also advertise AirPlay; this Mac is one of them.
  let own = Host.current().localizedName ?? ""
  return finder.names.filter { $0 != own }.sorted().map {
    Output(id: "ap:\($0)", name: $0, kind: "airplay", active: false, connected: false)
  }
}

func setDefault(_ device: AudioObjectID) -> Bool {
  var value = device
  var where_ = address(kAudioHardwarePropertyDefaultOutputDevice)
  return AudioObjectSetPropertyData(AudioObjectID(kAudioObjectSystemObject), &where_, 0, nil, UInt32(MemoryLayout<AudioObjectID>.size), &value) == noErr
}

func bluetoothAudio() -> [IOBluetoothDevice] {
  (IOBluetoothDevice.pairedDevices() as? [IOBluetoothDevice] ?? []).filter {
    $0.deviceClassMajor == UInt32(kBluetoothDeviceClassMajorAudio)
  }
}

let arguments = CommandLine.arguments
switch arguments.count > 1 ? arguments[1] : "list" {
case "list":
  answer(list())
case "current":
  answer(list().filter { $0.active })
case "airplay":
  answer(airplay())
case "bluetooth":
  let known = Set(outputDevices().map { $0.name })
  answer(bluetoothAudio()
    .filter { !$0.isConnected() && !known.contains($0.name ?? "") }
    .map { Output(id: "bt:\($0.addressString ?? "")", name: $0.name ?? "Bluetooth device", kind: "bluetooth", active: false, connected: false) })
case "select":
  guard arguments.count > 2 else { failWith("Say which output.") }
  let id = arguments[2]
  if id.hasPrefix("bt:") {
    let addressText = String(id.dropFirst(3))
    guard let device = IOBluetoothDevice(addressString: addressText) else { failWith("That Bluetooth device is not paired.") }
    if !device.isConnected() && device.openConnection() != kIOReturnSuccess {
      failWith("\(device.name ?? "The device") did not connect. Make sure it is on and nearby.")
    }
    // Its sound output shows up a few seconds after it connects.
    let name = device.name ?? ""
    for _ in 0..<40 {
      if let output = outputDevices().first(where: { $0.name == name }), setDefault(output.id) { answer(["ok": true]) }
      Thread.sleep(forTimeInterval: 0.25)
    }
    failWith("\(name) connected, but macOS has not offered it as a sound output yet. Try again in a moment.")
  }
  let uid = id.hasPrefix("ca:") ? String(id.dropFirst(3)) : id
  guard let device = outputDevices().first(where: { $0.uid == uid }) else { failWith("That output is gone. Open the list again.") }
  guard setDefault(device.id) else { failWith("Could not switch the sound to \(device.name).") }
  answer(["ok": true])
default:
  failWith("Unknown command.")
}
`
