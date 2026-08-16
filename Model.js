.pragma library

var PERIODS = [
  { value: "today", label: "Today", date: "today", summaryPeriod: "day", series: "hourly" },
  { value: "7d", label: "7d", date: "last7", summaryPeriod: "range", series: "daily" },
  { value: "30d", label: "30d", date: "last30", summaryPeriod: "range", series: "daily" }
]

function trim(value) {
  return String(value === undefined || value === null ? "" : value).replace(/^\s+|\s+$/g, "")
}

function emptyConfig() {
  return {
    url: "",
    token: "",
    siteIds: [],
    period: "today",
    lastMinutes: 5,
    showLiveCount: true
  }
}

function emptySnapshot() {
  return { live: 0, visits: 0, unique: 0, actions: 0, series: [], sites: [] }
}

function emptySummary() {
  return { visits: 0, unique: 0, actions: 0 }
}

function parseConfig(raw) {
  var cfg = emptyConfig()
  try {
    var data = JSON.parse(String(raw || ""))
    if (!data || typeof data !== "object") return cfg
    return {
      url: normalizeUrl(data.url),
      token: trim(data.token),
      siteIds: normalizeIds(data.siteIds),
      period: periodOrDefault(data.period),
      lastMinutes: clampMinutes(data.lastMinutes),
      showLiveCount: data.showLiveCount !== false
    }
  } catch (e) {
    return cfg
  }
}

function serializeConfig(cfg) {
  var data = cfg && typeof cfg === "object" ? cfg : emptyConfig()
  return JSON.stringify({
    url: normalizeUrl(data.url),
    token: String(data.token || ""),
    siteIds: normalizeIds(data.siteIds),
    period: periodOrDefault(data.period),
    lastMinutes: clampMinutes(data.lastMinutes),
    showLiveCount: data.showLiveCount !== false
  }, null, 2) + "\n"
}

function patchConfig(cfg, values) {
  var next = parseConfig(serializeConfig(cfg))
  if (!values || typeof values !== "object") return next
  if (values.url !== undefined) next.url = normalizeUrl(values.url)
  if (values.token !== undefined) next.token = trim(values.token)
  if (values.siteIds !== undefined) next.siteIds = normalizeIds(values.siteIds)
  if (values.period !== undefined) next.period = periodOrDefault(values.period)
  if (values.lastMinutes !== undefined) next.lastMinutes = clampMinutes(values.lastMinutes)
  if (values.showLiveCount !== undefined) next.showLiveCount = values.showLiveCount !== false
  return next
}

function clampMinutes(value) {
  var minutes = parseInt(value, 10)
  return isNaN(minutes) ? 5 : Math.max(1, Math.min(60, minutes))
}

function normalizeUrl(value) {
  var url = trim(value)
  if (!url) return ""
  if (!/^https?:\/\//i.test(url)) url = "https://" + url
  return url.replace(/\/+$/, "")
}

function normalizeIds(value) {
  if (value === undefined || value === null) return []
  var src = Array.isArray(value) ? value : String(value).split(",")
  var out = []
  var seen = {}
  for (var i = 0; i < src.length; i++) {
    var id = trim(src[i])
    if (!id || seen[id]) continue
    seen[id] = true
    out.push(id)
  }
  return out
}

function periodInfo(value) {
  var period = String(value || "")
  for (var i = 0; i < PERIODS.length; i++) {
    if (PERIODS[i].value === period) return PERIODS[i]
  }
  return PERIODS[0]
}

function periodOrDefault(value) {
  return periodInfo(value).value
}

function configured(cfg) {
  return !!(cfg && normalizeUrl(cfg.url) && trim(cfg.token))
}

function parseSites(raw) {
  var data = asJson(raw)
  if (!data || isApiError(data) || !Array.isArray(data)) return []
  var out = []
  for (var i = 0; i < data.length; i++) {
    var row = data[i]
    if (!row) continue
    var id = String(row.idsite !== undefined ? row.idsite : (row.id !== undefined ? row.id : ""))
    if (!id) continue
    out.push({
      id: id,
      name: String(row.name || ("Site " + id)),
      url: String(row.main_url || row.url || "")
    })
  }
  return out
}

function siteOptions(sites) {
  var rows = Array.isArray(sites) ? sites : []
  var out = []
  for (var i = 0; i < rows.length; i++) {
    out.push({
      value: String(rows[i].id),
      label: String(rows[i].name || rows[i].id),
      description: String(rows[i].url || "")
    })
  }
  return out
}

function selectedSites(sites, ids) {
  var wanted = normalizeIds(ids)
  var rows = Array.isArray(sites) ? sites : []
  if (!wanted.length) return rows.slice()
  var set = {}
  for (var i = 0; i < wanted.length; i++) set[wanted[i]] = true
  var out = []
  for (var j = 0; j < rows.length; j++) {
    if (set[String(rows[j].id)]) out.push(rows[j])
  }
  return out
}

function siteSummaryLabel(sites, ids) {
  var selected = selectedSites(sites, ids)
  if (!selected.length) return "No sites selected"
  if (selected.length === 1) return selected[0].name
  return selected.length + " sites"
}

function parseLive(raw) {
  var data = asJson(raw)
  if (isApiError(data)) return 0
  var row = firstRow(data)
  return row ? metric(row, ["visitors", "visits"]) : 0
}

function parseSummary(raw) {
  var data = asJson(raw)
  if (!data || isApiError(data)) return emptySummary()
  if (Array.isArray(data) && data.length === 0) return emptySummary()
  if (isKeyedMap(data)) {
    var merged = emptySummary()
    for (var key in data) {
      if (!Object.prototype.hasOwnProperty.call(data, key)) continue
      merged = addSummary(merged, parseSummary(data[key]))
    }
    return merged
  }
  var row = firstRow(data) || data
  return {
    visits: metric(row, ["nb_visits", "visits"]),
    unique: metric(row, ["nb_uniq_visitors", "nb_users", "unique"]),
    actions: metric(row, ["nb_actions", "actions"])
  }
}

function addSummary(left, right) {
  left = left || emptySummary()
  right = right || emptySummary()
  return {
    visits: left.visits + right.visits,
    unique: left.unique + right.unique,
    actions: left.actions + right.actions
  }
}

function parseHourlySeries(raw) {
  var data = asJson(raw)
  if (!data || isApiError(data)) return zeroHours()
  var rows = Array.isArray(data) ? data : []
  var values = []
  for (var i = 0; i < 24; i++) values.push(0)
  for (var j = 0; j < rows.length; j++) {
    var row = rows[j]
    if (!row) continue
    var hour = hourIndex(row)
    if (hour < 0 || hour > 23) continue
    values[hour] += metric(row, ["nb_visits", "visits", "value"])
  }
  var out = []
  for (var h = 0; h < 24; h++) out.push({ label: hourLabel(h), value: values[h] })
  return out
}

function parseDailySeries(raw) {
  var data = asJson(raw)
  if (!data || isApiError(data) || Array.isArray(data)) return []
  var dates = []
  for (var key in data) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue
    if (/^\d{4}-\d{2}-\d{2}$/.test(key)) dates.push(key)
  }
  dates.sort()
  var out = []
  for (var i = 0; i < dates.length; i++) {
    out.push({ label: shortDateLabel(dates[i]), value: numberValue(data[dates[i]]) })
  }
  return out
}

function mergeSeries(seriesList) {
  var lists = Array.isArray(seriesList) ? seriesList : []
  if (!lists.length) return []
  var first = lists[0] || []
  var out = []
  for (var i = 0; i < first.length; i++) {
    var total = 0
    for (var j = 0; j < lists.length; j++) {
      var row = lists[j] && lists[j][i] ? lists[j][i] : null
      total += row ? numberValue(row.value) : 0
    }
    out.push({
      label: first[i] && first[i].label ? first[i].label : String(i),
      value: total
    })
  }
  return out
}

function seriesValues(series) {
  var rows = Array.isArray(series) ? series : []
  var out = []
  for (var i = 0; i < rows.length; i++) out.push(numberValue(rows[i] && rows[i].value))
  return out
}

function seriesLabels(series) {
  var rows = Array.isArray(series) ? series : []
  var out = []
  for (var i = 0; i < rows.length; i++) out.push(rows[i] && rows[i].label ? String(rows[i].label) : "")
  return out
}

function formatCount(value) {
  var n = numberValue(value)
  if (n >= 1000000) return (n / 1000000).toFixed(n >= 10000000 ? 0 : 1).replace(/\.0$/, "") + "M"
  if (n >= 10000) return Math.round(n / 1000) + "k"
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k"
  return String(n)
}

function asJson(raw) {
  if (raw && typeof raw === "object") return raw
  try {
    return JSON.parse(String(raw || ""))
  } catch (e) {
    return null
  }
}

function isApiError(data) {
  return !!(data && data.result === "error")
}

function isKeyedMap(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false
  if (data.nb_visits !== undefined || data.nb_uniq_visitors !== undefined) return false
  for (var key in data) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue
    return /^\d+$/.test(key) || /^\d{4}-\d{2}-\d{2}$/.test(key)
  }
  return false
}

function firstRow(data) {
  if (Array.isArray(data)) return data.length ? data[0] : null
  return data
}

function metric(row, keys) {
  if (!row || typeof row !== "object") return 0
  for (var i = 0; i < keys.length; i++) {
    if (row[keys[i]] !== undefined && row[keys[i]] !== null && row[keys[i]] !== "")
      return numberValue(row[keys[i]])
  }
  return 0
}

function numberValue(value) {
  var n = parseFloat(String(value === undefined || value === null ? "0" : value))
  return isNaN(n) ? 0 : n
}

function hourIndex(row) {
  var segment = String(row.segment || "")
  var match = segment.match(/(?:visitLocalHour|visitStartServerHour)==(\d{1,2})/)
  if (match) return parseInt(match[1], 10)
  var label = String(row.label || "")
  var hourMatch = label.match(/^(\d{1,2})/)
  if (!hourMatch) return -1
  var hour = parseInt(hourMatch[1], 10)
  if (/pm/i.test(label) && hour < 12) hour += 12
  if (/am/i.test(label) && hour === 12) hour = 0
  return hour
}

function hourLabel(hour) {
  var h = ((hour % 12) + 12) % 12
  if (h === 0) h = 12
  return h + (hour < 12 ? "a" : "p")
}

function shortDateLabel(iso) {
  var parts = String(iso || "").split("-")
  if (parts.length !== 3) return String(iso || "")
  var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  var month = parseInt(parts[1], 10)
  var day = parseInt(parts[2], 10)
  if (month < 1 || month > 12) return String(iso)
  return months[month - 1] + " " + day
}

function zeroHours() {
  var out = []
  for (var h = 0; h < 24; h++) out.push({ label: hourLabel(h), value: 0 })
  return out
}

function apiErrorMessage(raw, fallback) {
  var data = asJson(raw)
  if (data && data.result === "error" && data.message) return String(data.message)
  return fallback || "Couldn't reach Matomo"
}

function pluginFile(url) {
  var value = String(url || "")
  if (value.indexOf("file://") === 0) {
    value = decodeURIComponent(value.slice(7))
    if (/^\/[A-Za-z]:\//.test(value)) value = value.slice(1)
  }
  return value
}
