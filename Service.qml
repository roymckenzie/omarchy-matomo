import QtQuick
import Quickshell
import Quickshell.Io
import "Model.js" as Model

// Loads ~/.local/state/omarchy/settings/matomo.json and talks to Matomo
// through bin/matomo-request so the API token never appears on argv.
Item {
  id: root

  readonly property string home: Quickshell.env("HOME")
  readonly property string stateDir: home + "/.local/state/omarchy/settings"
  readonly property string configPath: stateDir + "/matomo.json"
  readonly property string requestBin: Model.pluginFile(Qt.resolvedUrl("bin/matomo-request"))

  property var config: Model.emptyConfig()
  property var snapshot: Model.emptySnapshot()
  property var sites: []
  property bool loading: false
  property bool loadingSites: false
  property bool checking: false
  property bool connected: false
  property string lastError: ""
  property int liveSeconds: 30

  readonly property bool ready: Model.configured(config)
  readonly property string period: Model.periodOrDefault(config.period)
  readonly property var selectedIds: Model.normalizeIds(config.siteIds)
  readonly property var pickerIds: {
    if (selectedIds.length) return selectedIds
    var out = []
    for (var i = 0; i < sites.length; i++) out.push(String(sites[i].id))
    return out
  }
  readonly property var periodMeta: Model.periodInfo(period)
  readonly property int liveUsers: snapshot.live || 0
  readonly property int visits: snapshot.visits || 0
  readonly property int uniqueVisitors: snapshot.unique || 0
  readonly property int actions: snapshot.actions || 0
  readonly property var series: snapshot.series || []
  readonly property var chartValues: Model.seriesValues(series)
  readonly property var chartLabels: Model.seriesLabels(series)
  readonly property string siteLabel: Model.siteSummaryLabel(sites, selectedIds)
  readonly property var siteChoices: Model.siteOptions(sites)
  readonly property bool showLiveCount: config.showLiveCount !== false
  readonly property string barIcon: "󰄨"
  readonly property string barLabel: (!ready || !showLiveCount) ? barIcon : Model.formatCount(liveUsers)
  readonly property string barTooltip: !ready
    ? "Matomo — add your site URL and API token"
    : (liveUsers + " live · " + Model.formatCount(visits) + " visits · " + siteLabel)

  property bool _writingConfig: false
  property bool _pendingRefresh: false
  property string _inflightPeriod: ""
  property var _inflightIds: []

  function refresh() {
    if (!ready) return
    if (requestProc.running) {
      _pendingRefresh = true
      return
    }
    loading = true
    loadingSites = !sites.length
    lastError = ""
    _pendingRefresh = false
    _inflightPeriod = period
    _inflightIds = siteIdList()
    requestProc.command = buildBulkCommand()
    requestProc.running = true
  }

  function siteIdList() {
    if (selectedIds.length) return selectedIds.slice()
    var out = []
    for (var i = 0; i < sites.length; i++) out.push(String(sites[i].id))
    return out
  }

  function buildBulkCommand() {
    var args = [requestBin, configPath, "API.getBulkRequest"]
    var urls = ["method=SitesManager.getSitesWithAtLeastViewAccess"]
    var ids = siteIdList()
    var info = periodMeta
    var minutes = String(config.lastMinutes || 5)

    // Live.getCounters does not sum comma-separated idSite lists here.
    for (var i = 0; i < ids.length; i++) {
      urls.push("method=Live.getCounters&idSite=" + ids[i] + "&lastMinutes=" + minutes)
      urls.push("method=VisitsSummary.get&idSite=" + ids[i] + "&period=" + info.summaryPeriod + "&date=" + info.date)
      if (info.series === "hourly")
        urls.push("method=VisitTime.getVisitInformationPerLocalTime&idSite=" + ids[i] + "&period=day&date=today")
      else
        urls.push("method=VisitsSummary.getVisits&idSite=" + ids[i] + "&period=day&date=" + info.date)
    }

    for (var u = 0; u < urls.length; u++) args.push("urls[" + u + "]=" + urls[u])
    return args
  }

  function failRequest(message) {
    loading = false
    loadingSites = false
    checking = false
    lastError = message
  }

  function applyBulk(raw, exitCode) {
    if (exitCode !== 0) {
      failRequest(exitCode === 2 ? "Matomo rejected the API token" : Model.apiErrorMessage(raw, "Couldn't reach Matomo"))
      return
    }

    var payload = Model.asJson(raw)
    if (Model.isApiError(payload)) {
      failRequest(Model.apiErrorMessage(payload, "Couldn't reach Matomo"))
      return
    }
    if (!Array.isArray(payload) || !payload.length) {
      failRequest("Matomo returned an empty response")
      return
    }

    var parsedSites = Model.parseSites(payload[0])
    if (parsedSites.length) sites = parsedSites
    loadingSites = false
    if (Model.isApiError(payload[0])) {
      failRequest(Model.apiErrorMessage(payload[0], "Couldn't load sites"))
      return
    }

    var ids = (_inflightIds && _inflightIds.length) ? _inflightIds.slice() : siteIdList()
    if (!ids.length && parsedSites.length) {
      var allIds = []
      for (var s = 0; s < parsedSites.length; s++) allIds.push(parsedSites[s].id)
      persist({ siteIds: allIds }, false)
      _pendingRefresh = true
      return
    }
    if (!ids.length) {
      failRequest("No sites available for this token")
      return
    }

    // Interleaved per site: live, summary, series. A sites-only reply is
    // one element and must not be applied as an empty snapshot.
    if (payload.length < 1 + ids.length * 3) {
      _pendingRefresh = true
      return
    }

    var info = Model.periodInfo(_inflightPeriod || period)
    var live = 0
    var merged = Model.emptySummary()
    var seriesList = []
    for (var i = 0; i < ids.length; i++) {
      var base = 1 + i * 3
      live += Model.parseLive(payload[base])
      merged = Model.addSummary(merged, Model.parseSummary(payload[base + 1]))
      seriesList.push(info.series === "hourly"
        ? Model.parseHourlySeries(payload[base + 2])
        : Model.parseDailySeries(payload[base + 2]))
    }

    snapshot = {
      live: live,
      visits: merged.visits,
      unique: merged.unique,
      actions: merged.actions,
      series: Model.mergeSeries(seriesList),
      sites: sites
    }
    lastError = ""
    loading = false
    checking = false
    connected = true
    if (period !== (_inflightPeriod || period)) _pendingRefresh = true
  }

  function persist(values, thenRefresh) {
    config = Model.patchConfig(config, values)
    _writingConfig = true
    ensureDirProc.running = true
    configFile.setText(Model.serializeConfig(config))
    chmodProc.running = true
    if (thenRefresh === true) Qt.callLater(refresh)
  }

  function setPeriod(value) {
    if (Model.periodOrDefault(value) === period) return
    persist({ period: value }, true)
  }

  function setSiteIds(ids) {
    persist({ siteIds: ids }, true)
  }

  function setShowLiveCount(enabled) {
    persist({ showLiveCount: enabled !== false }, false)
  }

  function saveConnection(url, token) {
    lastError = ""
    checking = true
    connected = false
    persist({ url: url, token: token }, true)
  }

  Process {
    id: ensureDirProc
    command: ["mkdir", "-p", root.stateDir]
    running: false
  }

  Process {
    id: chmodProc
    command: ["chmod", "600", root.configPath]
    running: false
  }

  Process {
    id: requestProc
    running: false
    stdout: StdioCollector { id: requestStdout; waitForEnd: true }
    stderr: StdioCollector { waitForEnd: true }
    onExited: function(exitCode) {
      root.applyBulk(String(requestStdout.text || ""), exitCode)
      if (root._pendingRefresh) {
        root._pendingRefresh = false
        Qt.callLater(root.refresh)
      }
    }
  }

  property FileView configFile: FileView {
    path: root.configPath
    watchChanges: true
    atomicWrites: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: {
      if (root._writingConfig) {
        root._writingConfig = false
        return
      }
      root.config = Model.parseConfig(text())
      if (root.ready) root.refresh()
    }
    onLoadFailed: root.config = Model.emptyConfig()
  }

  Timer {
    interval: root.liveSeconds * 1000
    running: root.ready
    repeat: true
    onTriggered: if (!requestProc.running) root.refresh()
  }

  Timer {
    interval: 1500
    running: true
    onTriggered: configFile.reload()
  }

  Component.onCompleted: {
    ensureDirProc.running = true
    Qt.callLater(function() { configFile.reload() })
    Qt.callLater(function() { if (root.ready) root.refresh() })
  }
}
