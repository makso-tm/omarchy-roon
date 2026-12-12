import QtQuick
import Quickshell.Io
import qs.Ui
import qs.Commons
import qs.Commons as Commons
import "Model.js" as Model

// Roon in the bar: what plays in the chosen zone, and a card to run it.
// Everything goes through the local roon-bridge service (see
// ~/.local/share/roon-bridge/bridge.js), which holds the Roon connection.
BarWidget {
  id: root
  moduleName: "io.github.makso-tm.roon"

  Translations { id: strings; directory: Qt.resolvedUrl("i18n") }
  function t(key) { return strings.t(key) }

  // ------------------------------------------------------------ settings --

  readonly property string bridge: {
    var url = String(setting("bridge", "http://127.0.0.1:47811"))
    // The bridge is local by design; anything else is refused.
    return /^http:\/\/(127\.0\.0\.1|localhost):[0-9]{2,5}$/.test(url) ? url : "http://127.0.0.1:47811"
  }
  readonly property real maxLabelWidth: Math.max(80, Math.min(600, Number(setting("maxLabelWidth", 260)) || 260))

  function persistSettings(values) {
    var entry = { id: root.moduleName }
    for (var existing in root.settings) if (existing !== "id") entry[existing] = root.settings[existing]
    for (var key in values) {
      if (values[key] === undefined) delete entry[key]
      else entry[key] = values[key]
    }
    root.settings = entry
    if (root.bar && root.bar.shell && typeof root.bar.shell.updateEntryInline === "function")
      root.bar.shell.updateEntryInline(root.moduleName, entry)
  }

  // --------------------------------------------------------------- state --

  property bool bridgeUp: false
  property bool connected: false
  property bool paired: false
  property string coreHost: ""
  property string coreName: ""
  property string mode: "auto"          // "auto" (search the network) or "manual"
  property string configuredHost: ""
  property int configuredPort: 9330
  property bool settingsOpen: false
  property string view: "player"        // "player" or "search"
  property var zones: []
  property var seekByZone: ({})
  property string lastError: ""

  readonly property var zone: Model.pickZone(zones, String(setting("zone", "")), String(setting("zoneName", "")))
  readonly property var np: zone ? zone.nowPlaying : null
  readonly property bool isPlaying: !!zone && zone.state === "playing"
  readonly property real seek: {
    if (!zone || !np) return 0
    var live = seekByZone[zone.id]
    return typeof live === "number" ? live : (np.seek || 0)
  }
  readonly property var volumeOutputs: zone ? zone.outputs.filter(function(o) { return o.volume !== null }) : []

  readonly property color fg: root.bar ? root.bar.foreground : Commons.Color.foreground
  readonly property color fgDim: Qt.darker(fg, 1.5)
  readonly property color barFg: root.bar ? root.barFg : Commons.Color.foreground
  readonly property string fontFamily: root.fontFamily

  property bool popupOpen: false
  property string drawer: ""   // "", "transfer" or "group"
  function close() { popupOpen = false; drawer = ""; settingsOpen = false; view = "player" }

  // Shows the search view with its query field focused, opening the card if
  // needed. The panel takes focus as it opens, so the field is focused after.
  function openSearch() {
    view = "search"
    if (!popupOpen) { drawer = ""; popupOpen = true; searchFocusTimer.restart() }
    else searchView.focusField()
  }

  Timer { id: searchFocusTimer; interval: 120; onTriggered: searchView.focusField() }

  function selectZone(z) {
    if (!z) return
    persistSettings({ zone: z.id, zoneName: z.name })
  }

  // Switching from the bar or the keyboard: the label shows the new zone's
  // name for a moment, since nothing else says which zone was picked.
  property string zoneFlash: ""
  Timer { id: zoneFlashTimer; interval: 2500; onTriggered: root.zoneFlash = "" }

  function switchZone(z) {
    if (!z) return false
    selectZone(z)
    zoneFlash = z.name
    zoneFlashTimer.restart()
    return true
  }

  // -------------------------------------------------------------- events --

  // Tells the bridge which zone this widget shows, so its MPRIS player (and
  // with it the media keys) follows. Sent when the zone changes, and again
  // after the bridge reconnects; a failed request is retried until the bridge
  // confirms it (#25). Only one request is out at a time, so the bridge cannot
  // apply them out of order; the answer sends the latest selection if it moved.
  property string followedZoneId: ""   // confirmed by the bridge
  property string followPending: ""    // sent, or waiting to be retried
  property bool followInFlight: false  // a request is out
  property int followSeq: 0            // bumped on reconnect to drop the answer in flight
  property var followXhr: null
  onZoneChanged: syncFollow()

  function syncFollow() {
    if (!bridgeUp || !zone || !Model.needsFollow(zone.id, followedZoneId, followPending, followInFlight)) return
    var id = zone.id
    var seq = followSeq
    followPending = id
    followInFlight = true
    // Until this request is confirmed, which zone the bridge follows is unknown:
    // an earlier request may have reached it even if its answer got lost.
    followedZoneId = ""
    followRetry.stop()
    followWatchdog.restart()
    followXhr = post("/command", { op: "follow", zone: id }, function(ok) {
      root.followInFlight = false
      root.followXhr = null
      followWatchdog.stop()
      if (seq !== root.followSeq) {         // a reconnect took over: start afresh
        root.syncFollow()
        return
      }
      if (ok) {
        root.followPending = ""
        root.followedZoneId = id
        followRetry.interval = 2000
        root.syncFollow()                   // the selection may have moved meanwhile
      } else if (root.zone && root.zone.id !== id) {
        root.followPending = ""             // a newer selection: send it right away
        root.syncFollow()
      } else {
        followRetry.start()
      }
    })
  }

  function resetFollow() {
    followSeq++
    followRetry.stop()
    followRetry.interval = 2000
    followPending = ""
    followedZoneId = ""
  }

  // Retries the pending follow, waiting longer each time, up to 30 s.
  Timer {
    id: followRetry
    interval: 2000
    onTriggered: {
      var id = root.followPending
      root.followPending = ""
      interval = Math.min(interval * 2, 30000)
      if (id !== "") root.syncFollow()
    }
  }

  // A request that gets no answer is aborted, which counts as a failure, so a
  // stuck one cannot hold back the next.
  Timer {
    id: followWatchdog
    interval: 10000
    onTriggered: if (root.followXhr) root.followXhr.abort()
  }

  function handleLine(line) {
    var msg = Model.parseLine(line)
    if (!msg) return
    if (msg.type === "state") {
      root.bridgeUp = true
      root.connected = !!msg.connected
      root.paired = !!msg.paired
      root.coreHost = Model.clampText(msg.host, Model.MAX_HOST)
      root.coreName = Model.clampText(msg.core, 120)
      root.mode = msg.mode === "manual" ? "manual" : "auto"
      root.configuredHost = Model.clampText(msg.configuredHost, Model.MAX_HOST)
      root.configuredPort = typeof msg.configuredPort === "number" ? msg.configuredPort : 9330
      root.seekByZone = ({})
      root.zones = msg.zones
      root.syncFollow()
    } else if (msg.type === "seek" && typeof msg.seek === "number") {
      var next = Object.assign({}, root.seekByZone)
      next[msg.zone] = msg.seek
      root.seekByZone = next
    }
  }

  Process {
    id: events
    command: ["curl", "-sSN", "--connect-timeout", "3", root.bridge + "/events"]
    running: true
    stdout: SplitParser { onRead: function(data) { root.handleLine(data) } }
    onExited: function() {
      root.resetFollow()
      root.bridgeUp = false
      root.connected = false
      root.paired = false
      root.zones = []
      reconnect.restart()
    }
  }

  Timer {
    id: reconnect
    interval: 5000
    onTriggered: events.running = true
  }

  // ------------------------------------------------------------ commands --

  // Saves where the bridge finds the Roon Core: "" searches the network.
  // `done(ok, status)`, if given, runs when the request ends (status 0 when
  // no answer came). post() returns the request, so a caller can abort one
  // that gets no answer.
  function configure(host, port, done) {
    return post("/config", { host: host, port: port }, done)
  }

  // `done(ok)`, if given, runs when the bridge answers. post() returns the
  // request, so a caller can abort one that gets no answer.
  function command(payload, done) { post("/command", payload, done) }

  // Library browsing; `done(ok, result)` gets the bridge's parsed reply.
  function browse(payload, done) {
    var xhr = new XMLHttpRequest()
    xhr.onreadystatechange = function() {
      if (xhr.readyState !== XMLHttpRequest.DONE) return
      var result = null
      if (xhr.status === 200 && xhr.responseText.length < 2 * 1024 * 1024) {
        try { result = JSON.parse(xhr.responseText) } catch (e) { result = null }
      }
      done(result !== null && typeof result === "object", result)
    }
    xhr.open("POST", root.bridge + "/browse")
    xhr.setRequestHeader("Content-Type", "application/json")
    xhr.send(JSON.stringify(payload))
    return xhr
  }

  function post(path, payload, done) {
    var xhr = new XMLHttpRequest()
    xhr.onreadystatechange = function() {
      if (xhr.readyState !== XMLHttpRequest.DONE) return
      if (done) done(xhr.status === 200, xhr.status)
      if (xhr.status === 200) return
      root.lastError = strings.t("error.command").arg(Model.clampText(String(xhr.responseText || xhr.status || "?").trim(), 120))
      errorTimer.restart()
    }
    xhr.open("POST", root.bridge + path)
    xhr.setRequestHeader("Content-Type", "application/json")
    xhr.send(JSON.stringify(payload))
    return xhr
  }

  Timer { id: errorTimer; interval: 4000; onTriggered: root.lastError = "" }

  function control(what) { if (zone) command({ op: "control", zone: zone.id, control: what }) }

  // Keyboard shortcuts: omarchy-shell io.github.makso-tm.roon <function>, or
  // { ipc = "io.github.makso-tm.roon.playPause" } in a Hyprland binding.
  function ipcControl(what) {
    if (!zone || !connected) return "unhandled"
    control(what)
    return "ok"
  }

  function ipcVolume(direction) {
    if (!zone || !connected || volumeOutputs.length === 0) return "unhandled"
    stepVolume(direction)
    return "ok"
  }

  // Mutes every output of the zone, or unmutes them all when all are muted.
  function ipcToggleMute() {
    if (!zone || !connected || volumeOutputs.length === 0) return "unhandled"
    var mute = volumeOutputs.some(function(o) { return !o.volume.muted })
    volumeOutputs.forEach(function(o) { command({ op: "mute", output: o.id, mute: mute }) })
    return "ok"
  }

  ShellIpc {
    target: "io.github.makso-tm.roon"

    function playPause(): string { return root.ipcControl("playpause") }
    function next(): string { return root.ipcControl("next") }
    function previous(): string { return root.ipcControl("previous") }
    function volumeUp(): string { return root.ipcVolume(1) }
    function volumeDown(): string { return root.ipcVolume(-1) }
    function toggleMute(): string { return root.ipcToggleMute() }
    function nextZone(): string { return root.switchZone(Model.nextZone(root.zones, root.zone)) ? "ok" : "unhandled" }
    function previousZone(): string { return root.switchZone(Model.previousZone(root.zones, root.zone)) ? "ok" : "unhandled" }
    function search(): string {
      if (!root.paired) return "unhandled"
      root.openSearch()
      return "ok"
    }
    function toggle(): string {
      if (root.popupOpen) root.close()
      else { root.drawer = ""; root.popupOpen = true }
      return "ok"
    }
  }

  function stepVolume(direction) {
    volumeOutputs.forEach(function(o) {
      command({ op: "volume", output: o.id, how: "relative_step", value: direction })
    })
  }

  // ----------------------------------------------------------------- bar --

  readonly property string glyph: !paired ? "\u{F075A}" : isPlaying ? "\u{F03E4}" : "\u{F040A}"
  readonly property string label: {
    if (zoneFlash !== "") return zoneFlash
    if (!zone) return ""
    if (!np) return zone.name
    return np.title + (np.artist ? " – " + np.artist : "")
  }

  readonly property bool acceptsUnderFullscreen: true
  implicitWidth: row.implicitWidth + Style.space(14)
  implicitHeight: barSize

  Row {
    id: row
    anchors.centerIn: parent
    spacing: Style.space(6)

    Text {
      id: glyphText
      textFormat: Text.PlainText
      anchors.verticalCenter: parent.verticalCenter
      text: root.glyph
      color: root.paired && root.np ? root.barFg : Qt.darker(root.barFg, 1.5)
      font.family: root.fontFamily
      font.pixelSize: Style.font.body
    }

    Text {
      textFormat: Text.PlainText
      anchors.verticalCenter: parent.verticalCenter
      visible: !root.vertical && root.label !== ""
      text: root.label
      width: Math.min(root.maxLabelWidth, implicitWidth)
      elide: Text.ElideRight
      color: root.isPlaying ? root.barFg : Qt.darker(root.barFg, 1.3)
      font.family: root.fontFamily
      font.pixelSize: Style.font.body
    }
  }

  MouseArea {
    anchors.fill: parent
    hoverEnabled: true
    cursorShape: Qt.PointingHandCursor
    acceptedButtons: Qt.LeftButton | Qt.RightButton | Qt.MiddleButton

    onClicked: function(mouse) {
      if (mouse.button === Qt.MiddleButton) root.control("playpause")
      else if (mouse.button === Qt.RightButton) root.switchZone(Model.nextZone(root.zones, root.zone))
      else { root.drawer = ""; root.popupOpen = !root.popupOpen }
    }
    onWheel: function(wheel) {
      if (wheel.angleDelta.y > 0) root.stepVolume(1)
      else if (wheel.angleDelta.y < 0) root.stepVolume(-1)
    }
    onEntered: if (root.bar) root.bar.showTooltip(root, root.np
      ? strings.t("tooltip.playing").arg(root.zone.name).arg(root.np.title + (root.np.artist ? " — " + root.np.artist : ""))
      : strings.t("tooltip.idle"))
    onExited: if (root.bar) root.bar.hideTooltip(root)
  }

  // --------------------------------------------------------------- popup --

  component Label: Text {
    textFormat: Text.PlainText
    color: root.fg
    font.family: root.fontFamily
    font.pixelSize: Style.font.body
    elide: Text.ElideRight
  }

  // A KeyboardPanel rather than a PopupCard: the card has a text field (the
  // Roon Core address), and an xdg-popup never gets keyboard focus.
  KeyboardPanel {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    focusTarget: column
    contentWidth: popup.fittedContentWidth(Style.space(360))
    contentHeight: popup.fittedContentHeight(column.implicitHeight)

    Column {
      id: column
      width: parent.width
      spacing: Style.space(10)
      Keys.onEscapePressed: root.close()
      Keys.onPressed: function(event) {
        if (event.key === Qt.Key_F && (event.modifiers & Qt.ControlModifier) && root.paired) {
          root.openSearch()
          event.accepted = true
        }
      }

      // Bridge missing, or nothing to control yet.
      Column {
        width: parent.width
        spacing: Style.space(4)
        visible: !root.bridgeUp || (root.paired && root.zones.length === 0)

        Label {
          width: parent.width
          wrapMode: Text.Wrap
          font.pixelSize: Style.font.subtitle
          font.bold: true
          text: !root.bridgeUp ? strings.t("status.bridgeDown") : strings.t("status.noZones")
        }
        Label {
          width: parent.width
          wrapMode: Text.Wrap
          color: root.fgDim
          font.pixelSize: Style.font.bodySmall
          visible: !root.bridgeUp
          text: strings.t("status.bridgeHint")
        }
      }

      // Zones, and the way into the connection settings.
      Row {
        width: parent.width
        spacing: Style.space(4)
        visible: root.bridgeUp

        Flow {
          id: zoneFlow
          width: parent.width - searchButton.width - settingsButton.width - parent.spacing * 2
          spacing: Style.space(4)

          Repeater {
            model: root.paired && root.zones.length > 1 ? root.zones : []
            Button {
              required property var modelData
              text: modelData.name
              iconText: modelData.state === "playing" ? "\u{F040A}" : ""
              iconSize: Style.font.bodySmall
              fontSize: Style.font.bodySmall
              foreground: root.fg
              selected: root.zone && root.zone.id === modelData.id
              bordered: selected
              onClicked: { root.drawer = ""; root.selectZone(modelData) }
            }
          }
        }

        Button {
          id: searchButton
          visible: root.paired
          width: visible ? implicitWidth : 0
          iconText: "\u{F0349}"
          tooltipText: strings.t("search.title")
          foreground: root.fg
          selected: root.view === "search"
          opacity: selected ? 1 : 0.55
          onClicked: {
            if (root.view === "search") root.view = "player"
            else root.openSearch()
          }
        }

        Button {
          id: settingsButton
          iconText: "\u{F0493}"
          tooltipText: strings.t("conn.settings")
          foreground: root.fg
          selected: root.settingsOpen
          opacity: selected ? 1 : 0.55
          onClicked: root.settingsOpen = !root.settingsOpen
        }
      }

      ConnectionSettings {
        id: connection
        width: parent.width
        owner: root
        strings: strings
        visible: root.bridgeUp && (root.settingsOpen || !root.paired)
      }

      PanelSeparator { visible: connection.visible && !!root.zone; foreground: root.fg }

      SearchView {
        id: searchView
        width: parent.width
        owner: root
        strings: strings
        visible: root.paired && root.view === "search"
      }

      // The player: everything below the header while not searching.
      Column {
        id: playerView
        width: parent.width
        spacing: Style.space(10)
        visible: root.view === "player"

        // Now playing.
        Row {
          width: parent.width
          spacing: Style.space(10)
          visible: !!root.zone

          BorderSurface {
            id: artFrame
            width: Style.space(72)
            height: Style.space(72)
            radius: Style.spacing.labelGap
            color: Style.normalFillFor(root.fg, Commons.Color.accent)
            borderSpec: Border.controlSpec("normal", root.fg, Commons.Color.accent)

            SizedImage {
              id: art
              anchors.fill: parent
              anchors.margins: Style.space(2)
              crop: true
              url: popup.visible && root.np && root.np.image ? root.bridge + "/image/" + root.np.image + "?s=160" : ""
              visible: String(url) !== ""
            }
            Text {
              textFormat: Text.PlainText
              anchors.centerIn: parent
              visible: art.status !== Image.Ready
              text: "\u{F075A}"
              color: root.fg
              font.family: root.fontFamily
              font.pixelSize: Style.font.displayLarge
            }
          }

          Column {
            width: parent.width - artFrame.width - parent.spacing
            spacing: Style.space(3)
            anchors.verticalCenter: parent.verticalCenter

            Label {
              width: parent.width
              font.pixelSize: Style.font.subtitle
              font.bold: true
              text: root.np ? root.np.title : strings.t("zone.nothing")
            }
            Label {
              width: parent.width
              color: Qt.darker(root.fg, 1.3)
              font.pixelSize: Style.font.bodySmall
              visible: text !== ""
              text: root.np ? root.np.artist : ""
            }
            Label {
              width: parent.width
              color: root.fgDim
              font.pixelSize: Style.font.caption
              visible: text !== ""
              text: root.np ? root.np.album : ""
            }
            Label {
              width: parent.width
              color: root.fgDim
              font.pixelSize: Style.font.caption
              text: root.zone ? root.zone.name + "  ·  " + strings.t("zone.state." + (root.zone.state || "stopped")) : ""
            }
          }
        }

        // Seek.
        Row {
          width: parent.width
          spacing: Style.space(8)
          visible: !!root.np && typeof root.np.length === "number" && root.np.length > 0
          LayoutMirroring.enabled: false
          LayoutMirroring.childrenInherit: true

          Label {
            id: elapsed
            anchors.verticalCenter: parent.verticalCenter
            font.pixelSize: Style.font.caption
            color: root.fgDim
            font.features: { "tnum": 1 }
            text: Model.formatTime(seekSlider.dragging ? seekSlider.liveValue : root.seek)
          }
          PanelSlider {
            id: seekSlider
            bar: root.bar
            anchors.verticalCenter: parent.verticalCenter
            width: parent.width - elapsed.implicitWidth - total.implicitWidth - parent.spacing * 2
            minimum: 0
            maximum: root.np && root.np.length ? root.np.length : 1
            step: 1
            value: root.seek
            enabled: !!(root.zone && root.zone.canSeek)
            onReleased: function(v) { if (root.zone) root.command({ op: "seek", zone: root.zone.id, seconds: v }) }
          }
          Label {
            id: total
            anchors.verticalCenter: parent.verticalCenter
            font.pixelSize: Style.font.caption
            color: root.fgDim
            font.features: { "tnum": 1 }
            text: Model.formatTime(root.np ? root.np.length : null)
          }
        }

        // Transport.
        Row {
          anchors.horizontalCenter: parent.horizontalCenter
          spacing: Style.space(4)
          visible: !!root.zone
          LayoutMirroring.enabled: false
          LayoutMirroring.childrenInherit: true

          Button {
            iconText: root.zone && root.zone.shuffle ? "\u{F049F}" : "\u{F049E}"
            tooltipText: strings.t("control.shuffle")
            foreground: root.fg
            selected: !!(root.zone && root.zone.shuffle)
            opacity: selected ? 1 : 0.55
            onClicked: root.command({ op: "settings", zone: root.zone.id, shuffle: !root.zone.shuffle })
          }
          Button {
            iconText: "\u{F04AE}"
            tooltipText: strings.t("control.previous")
            foreground: root.fg
            enabled: !!(root.zone && root.zone.canPrevious)
            opacity: enabled ? 1 : 0.4
            onClicked: root.control("previous")
          }
          Button {
            iconText: root.isPlaying ? "\u{F03E4}" : "\u{F040A}"
            tooltipText: strings.t("control.playPause")
            foreground: root.fg
            iconSize: Style.font.iconLarge
            horizontalPadding: Style.spacing.panelGap
            enabled: !!(root.zone && (root.zone.canPlay || root.zone.canPause))
            opacity: enabled ? 1 : 0.4
            onClicked: root.control("playpause")
          }
          Button {
            iconText: "\u{F04AD}"
            tooltipText: strings.t("control.next")
            foreground: root.fg
            enabled: !!(root.zone && root.zone.canNext)
            opacity: enabled ? 1 : 0.4
            onClicked: root.control("next")
          }
          Button {
            readonly property string loop: (root.zone && root.zone.loop) || "disabled"
            iconText: loop === "loop_one" ? "\u{F0458}" : loop === "loop" ? "\u{F0456}" : "\u{F0457}"
            tooltipText: strings.t("control.loop." + loop)
            foreground: root.fg
            selected: loop !== "disabled"
            opacity: selected ? 1 : 0.55
            onClicked: root.command({ op: "settings", zone: root.zone.id, loop: Model.nextLoop(loop) })
          }
          Button {
            iconText: "\u{F0439}"
            tooltipText: strings.t("control.radio")
            foreground: root.fg
            selected: !!(root.zone && root.zone.radio)
            opacity: selected ? 1 : 0.55
            onClicked: root.command({ op: "settings", zone: root.zone.id, radio: !root.zone.radio })
          }
        }

        // Volume, one row per output that has it.
        PanelSeparator { visible: root.volumeOutputs.length > 0; foreground: root.fg }

        Column {
          width: parent.width
          spacing: Style.space(4)
          visible: root.volumeOutputs.length > 0

          Repeater {
            model: root.volumeOutputs
            VolumeRow {
              required property var modelData
              width: parent.width
              output: modelData
              owner: root
              showName: root.zone && root.zone.outputs.length > 1
            }
          }
        }

        // Up next.
        Column {
          width: parent.width
          spacing: Style.space(3)
          visible: !!root.zone && root.zone.queue.length > 1

          PanelSeparator { foreground: root.fg }
          Label {
            font.pixelSize: Style.font.caption
            font.bold: true
            color: root.fgDim
            text: strings.t("queue.title")
          }
          Repeater {
            // The first queue item is the one playing now.
            model: root.zone ? root.zone.queue.slice(1, 4) : []
            Row {
              required property var modelData
              width: parent.width
              spacing: Style.space(8)
              Label {
                id: queueLen
                font.pixelSize: Style.font.caption
                color: root.fgDim
                text: Model.formatTime(modelData.length)
              }
              Label {
                width: parent.width - queueLen.width - parent.spacing
                font.pixelSize: Style.font.bodySmall
                text: modelData.title + (modelData.artist ? "  ·  " + modelData.artist : "")
              }
            }
          }
        }

        // Transfer and group.
        Column {
          width: parent.width
          spacing: Style.space(6)
          visible: !!root.zone && root.zones.length > 0

          PanelSeparator { foreground: root.fg }

          Row {
            spacing: Style.space(6)
            Button {
              iconText: "\u{F04E1}"
              text: strings.t("action.transfer")
              fontSize: Style.font.bodySmall
              iconSize: Style.font.body
              foreground: root.fg
              selected: root.drawer === "transfer"
              bordered: true
              onClicked: root.drawer = root.drawer === "transfer" ? "" : "transfer"
            }
            Button {
              iconText: "\u{F0339}"
              text: strings.t("action.group")
              fontSize: Style.font.bodySmall
              iconSize: Style.font.body
              foreground: root.fg
              selected: root.drawer === "group"
              bordered: true
              onClicked: root.drawer = root.drawer === "group" ? "" : "group"
            }
          }

          Column {
            width: parent.width
            spacing: Style.space(4)
            visible: root.drawer !== ""

            readonly property var targets: root.drawer === "transfer"
              ? root.zones.filter(function(z) { return root.zone && z.id !== root.zone.id })
              : Model.groupCandidates(root.zones, root.zone)

            Label {
              font.pixelSize: Style.font.caption
              color: root.fgDim
              text: parent.targets.length === 0
                ? strings.t(root.drawer === "transfer" ? "action.noTargets" : "action.noGroup")
                : strings.t(root.drawer === "transfer" ? "action.transferHint" : "action.groupHint")
            }
            Flow {
              width: parent.width
              spacing: Style.space(4)
              Repeater {
                model: parent.parent.targets
                Button {
                  required property var modelData
                  text: modelData.name
                  iconText: root.drawer === "transfer" ? "\u{F04C3}" : "\u{F0D38}"
                  fontSize: Style.font.bodySmall
                  iconSize: Style.font.body
                  foreground: root.fg
                  bordered: true
                  onClicked: {
                    if (root.drawer === "transfer") {
                      // Follow the music only once Roon has moved it.
                      var target = modelData
                      root.command({ op: "transfer", from: root.zone.id, to: target.id }, function(ok) {
                        if (ok) root.selectZone(target)
                      })
                    } else {
                      var ids = root.zone.outputs.map(function(o) { return o.id })
                      ids.push(modelData.id)
                      root.command({ op: "group", outputs: ids })
                    }
                    root.drawer = ""
                  }
                }
              }
            }
          }
        }

      }

      Label {
        width: parent.width
        wrapMode: Text.Wrap
        visible: root.lastError !== ""
        color: Commons.Color.urgent
        font.pixelSize: Style.font.caption
        text: root.lastError
      }
    }
  }
}
