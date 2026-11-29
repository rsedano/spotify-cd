// The source of the native helper that lets the turntable's wave follow the music: a small Swift
// program the worker compiles once with Apple's Command Line Tools (see src/audio.ts). It is kept
// here, as text, so the worker never depends on where Orca stores the plugin's files.
export const SWIFT_SOURCE = String.raw`// spotify-audio: listens to the Spotify app's sound (only Spotify's) and prints how loud each
// frequency band is, as JSON lines, up to 30 times a second:
//   {"status":"running"}
//   {"b":[0-100, ...32 bands from 40 Hz (bass) to 12 kHz]}
//   {"error":"permission"|"spotify_not_running"|"no_display"|"failed","message":"..."}
// It uses ScreenCaptureKit, so macOS asks once for Screen & System Audio Recording permission.
// Nothing is recorded or saved: each moment of sound becomes 32 numbers and is dropped.
// It exits when its standard input closes, so it never outlives the plugin worker.
import Accelerate
import CoreMedia
import Foundation
import ScreenCaptureKit

let bandCount = 32
let fftSize = 2048
let log2n = vDSP_Length(11)
let hop = fftSize / 2
let spotifyBundles: Set<String> = ["com.spotify.client"]

func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

final class Analyzer: NSObject, SCStreamOutput, SCStreamDelegate {
  private var samples: [Float] = []
  private let setup = vDSP_create_fftsetup(log2n, FFTRadix(kFFTRadix2))!
  private var window = [Float](repeating: 0, count: fftSize)
  private var real = [Float](repeating: 0, count: fftSize / 2)
  private var imag = [Float](repeating: 0, count: fftSize / 2)
  private var power = [Float](repeating: 0, count: fftSize / 2)
  private var levels = [Float](repeating: 0, count: bandCount)
  private var edges: [Int] = []
  private var tilt = [Float](repeating: 0, count: bandCount)
  private var sampleRate: Double = 48_000
  /** The loudest band lately, in dB; levels are relative to it, so quiet songs still move. */
  private var peak: Float = -40
  private var lastEmit = DispatchTime.now().uptimeNanoseconds

  override init() {
    super.init()
    vDSP_hann_window(&window, vDSP_Length(fftSize), Int32(vDSP_HANN_NORM))
    computeEdges()
  }

  /** FFT bins for 32 bands spaced on a log scale from 40 Hz to 12 kHz, each at least one bin wide. */
  private func computeEdges() {
    let low = 40.0, high = 12_000.0
    var bins: [Int] = []
    for i in 0...bandCount {
      let hz = low * pow(high / low, Double(i) / Double(bandCount))
      var bin = max(1, min(fftSize / 2 - 1, Int((hz / sampleRate * Double(fftSize)).rounded())))
      if let previous = bins.last { bin = max(bin, previous + 1) }
      bins.append(min(bin, fftSize / 2 - 1))
    }
    edges = bins
    tilt = (0..<bandCount).map { band in
      // +3 dB per octave above 1 kHz, as visualizers do, so treble shows next to the bass.
      let hz = low * pow(high / low, (Double(band) + 0.5) / Double(bandCount))
      return Float(3 * log2(hz / 1_000))
    }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .audio, buffer.isValid else { return }
    if let format = buffer.formatDescription?.audioStreamBasicDescription,
      format.mSampleRate > 0, format.mSampleRate != sampleRate {
      sampleRate = format.mSampleRate
      computeEdges()
    }
    try? buffer.withAudioBufferList { list, _ in
      guard let first = list.first, let data = first.mData else { return }
      let count = Int(first.mDataByteSize) / MemoryLayout<Float>.size
      samples.append(contentsOf: UnsafeBufferPointer(start: data.assumingMemoryBound(to: Float.self), count: count))
    }
    while samples.count >= fftSize {
      analyze()
      samples.removeFirst(hop)
    }
  }

  private func analyze() {
    var frame = [Float](repeating: 0, count: fftSize)
    vDSP_vmul(samples, 1, window, 1, &frame, 1, vDSP_Length(fftSize))
    real.withUnsafeMutableBufferPointer { realPointer in
      imag.withUnsafeMutableBufferPointer { imagPointer in
        var split = DSPSplitComplex(realp: realPointer.baseAddress!, imagp: imagPointer.baseAddress!)
        frame.withUnsafeBufferPointer { framePointer in
          framePointer.baseAddress!.withMemoryRebound(to: DSPComplex.self, capacity: fftSize / 2) {
            vDSP_ctoz($0, 2, &split, 1, vDSP_Length(fftSize / 2))
          }
        }
        vDSP_fft_zrip(setup, &split, 1, log2n, FFTDirection(FFT_FORWARD))
        vDSP_zvmags(&split, 1, &power, 1, vDSP_Length(fftSize / 2))
      }
    }

    var loudest: Float = -200
    var decibels = [Float](repeating: -200, count: bandCount)
    for band in 0..<bandCount {
      let start = edges[band]
      let end = max(start + 1, edges[band + 1])
      var sum: Float = 0
      for bin in start..<end { sum += power[bin] }
      let db = 10 * log10(sum / Float(end - start) + 1e-12) + tilt[band]
      decibels[band] = db
      loudest = max(loudest, db)
    }
    // Follow loudness changes: jump up at once, ease down over a few seconds.
    peak = max(loudest, peak - 0.04)
    let range: Float = 42
    for band in 0..<bandCount {
      let target = loudest < -110 ? 0 : min(1, max(0, (decibels[band] - (peak - range)) / range))
      // Hits land fast, then fall back more slowly, like a VU meter.
      levels[band] += (target - levels[band]) * (target > levels[band] ? 0.7 : 0.22)
    }

    let now = DispatchTime.now().uptimeNanoseconds
    if now - lastEmit >= 33_000_000 {
      lastEmit = now
      emit(["b": levels.map { Int(($0 * 100).rounded()) }])
    }
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    emit(["error": "stopped", "message": error.localizedDescription])
    exit(4)
  }
}

let analyzer = Analyzer()
let queue = DispatchQueue(label: "spotify-audio")
var activeStream: SCStream?

Task {
  do {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    guard let display = content.displays.first else {
      emit(["error": "no_display", "message": "No display to attach the audio capture to."])
      exit(2)
    }
    let apps = content.applications.filter { spotifyBundles.contains($0.bundleIdentifier) }
    guard !apps.isEmpty else {
      emit(["error": "spotify_not_running", "message": "The Spotify app is not running."])
      exit(3)
    }
    let filter = SCContentFilter(display: display, including: apps, exceptingWindows: [])
    let config = SCStreamConfiguration()
    config.capturesAudio = true
    config.sampleRate = 48_000
    config.channelCount = 1
    config.excludesCurrentProcessAudio = true
    // Audio only: keep the required video stream as small and slow as possible.
    config.width = 2
    config.height = 2
    config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
    let stream = SCStream(filter: filter, configuration: config, delegate: analyzer)
    try stream.addStreamOutput(analyzer, type: .audio, sampleHandlerQueue: queue)
    try stream.addStreamOutput(analyzer, type: .screen, sampleHandlerQueue: queue)
    try await stream.startCapture()
    activeStream = stream
    emit(["status": "running"])
  } catch {
    let code = (error as NSError).code
    // -3801: the person has not allowed Screen & System Audio Recording.
    emit(["error": code == -3801 ? "permission" : "failed", "message": error.localizedDescription])
    exit(2)
  }
}

// Stop when the worker goes away.
DispatchQueue.global().async {
  while readLine() != nil {}
  exit(0)
}
dispatchMain()
`
