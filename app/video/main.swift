// project-flow-video: makes a test video's copy for the pull request, under 10 MB, with AVFoundation only.
// H.264, 1280 pixels high, with the bitrate from a 9 MB target. The simulator's recorder writes a frame only
// when the screen changes, so the file can end before the recording did: the last picture is held until
// the recording's full length, which the tester passes in.
// Usage: project-flow-video <original> <copy> <seconds>
import AVFoundation

let arguments = CommandLine.arguments
guard arguments.count == 4, let recorded = Double(arguments[3]) else {
  FileHandle.standardError.write("usage: project-flow-video <original> <copy> <seconds>\n".data(using: .utf8)!)
  exit(2)
}
let source = AVURLAsset(url: URL(fileURLWithPath: arguments[1]))
let copy = URL(fileURLWithPath: arguments[2])
/** The copy's height, and the size it aims for: under GitHub's 10 MB, with room to spare. */
let height = 1280.0, targetBytes = 9_000_000.0
let fps: Int32 = 30
try? FileManager.default.removeItem(at: copy)

func fail(_ message: String) -> Never {
  FileHandle.standardError.write("\(message)\n".data(using: .utf8)!)
  exit(1)
}

guard let track = try? await source.loadTracks(withMediaType: .video).first else { fail("\(arguments[1]) has no video") }
let fileLength = try await source.load(.duration)
let size = try await track.load(.naturalSize)
// The copy is as long as the recording, never shorter than the file.
let length = CMTime(seconds: max(recorded, fileLength.seconds), preferredTimescale: 600)
let scale = min(1, height / size.height)
let width = Int(size.width * scale / 2) * 2, high = Int(size.height * scale / 2) * 2
let bitrate = Int(targetBytes * 8 / max(length.seconds, 1))

let reader = try AVAssetReader(asset: source)
let composition = AVMutableVideoComposition()
composition.renderSize = CGSize(width: width, height: high)
composition.frameDuration = CMTime(value: 1, timescale: fps)
let instruction = AVMutableVideoCompositionInstruction()
instruction.timeRange = CMTimeRange(start: .zero, duration: fileLength)
let layer = AVMutableVideoCompositionLayerInstruction(assetTrack: track)
layer.setTransform(CGAffineTransform(scaleX: Double(width) / size.width, y: Double(high) / size.height), at: .zero)
instruction.layerInstructions = [layer]
composition.instructions = [instruction]
let output = AVAssetReaderVideoCompositionOutput(
  videoTracks: [track],
  videoSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange])
output.videoComposition = composition
reader.add(output)

let writer = try AVAssetWriter(outputURL: copy, fileType: .mp4)
writer.shouldOptimizeForNetworkUse = true
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
  AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: high,
  AVVideoCompressionPropertiesKey: [
    AVVideoAverageBitRateKey: bitrate,
    AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
    AVVideoMaxKeyFrameIntervalDurationKey: 5,
  ],
])
writer.add(input)
guard reader.startReading(), writer.startWriting() else { fail("\(String(describing: reader.error ?? writer.error))") }
writer.startSession(atSourceTime: .zero)

let queue = DispatchQueue(label: "project-flow-video")
await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
  var last: CMSampleBuffer?
  var isRead = false, isFinished = false
  input.requestMediaDataWhenReady(on: queue) {
    while input.isReadyForMoreMediaData && !isFinished {
      if !isRead, let sample = output.copyNextSampleBuffer() {
        input.append(sample)
        last = sample
        continue
      }
      if !isRead {
        isRead = true
        continue
      }
      // The last picture again, one frame before the end, so that the copy keeps the recording's length.
      let frame = CMTime(value: 1, timescale: fps)
      let end = CMTimeSubtract(length, frame)
      if let last, CMTimeCompare(CMSampleBufferGetPresentationTimeStamp(last), end) < 0 {
        var timing = CMSampleTimingInfo(duration: frame, presentationTimeStamp: end, decodeTimeStamp: .invalid)
        var held: CMSampleBuffer?
        if CMSampleBufferCreateCopyWithNewTiming(allocator: nil, sampleBuffer: last, sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleBufferOut: &held) == noErr, let held {
          input.append(held)
        }
      }
      isFinished = true
      input.markAsFinished()
      done.resume()
    }
  }
}
writer.endSession(atSourceTime: length)
await writer.finishWriting()
guard writer.status == .completed, reader.status == .completed else { fail("\(String(describing: writer.error ?? reader.error))") }
print("\(width)x\(high), \(bitrate / 1000) kbit/s, \(length.seconds) s")
