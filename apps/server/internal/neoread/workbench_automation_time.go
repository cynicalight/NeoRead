package neoread

import (
	"errors"
	"slices"
	"time"
	_ "time/tzdata"
)

const (
	automationMinuteLayout = "2006-01-02T15:04"
	automationTimeLayout   = "15:04"
)

type workbenchAutomationRule struct {
	Kind       string `json:"kind"`
	TimeZone   string `json:"timeZone"`
	At         string `json:"at,omitempty"`
	Time       string `json:"time,omitempty"`
	Weekdays   []int  `json:"weekdays,omitempty"`
	DayOfMonth int    `json:"dayOfMonth,omitempty"`
}

type automationCalendar struct {
	rule     workbenchAutomationRule
	location *time.Location
	clock    time.Time
}

// Intl.DateTimeFormat can return a fixed offset instead of an IANA name.
func automationLocation(zone string) (*time.Location, error) {
	if len(zone) == 6 && (zone[0] == '+' || zone[0] == '-') {
		clock, err := time.Parse(automationTimeLayout, zone[1:])
		if err != nil {
			return nil, err
		}
		offset := clock.Hour()*3600 + clock.Minute()*60
		if zone[0] == '-' {
			offset = -offset
		}
		return time.FixedZone(zone, offset), nil
	}
	return time.LoadLocation(zone)
}

func parseAutomationCalendar(rule workbenchAutomationRule) (automationCalendar, error) {
	if rule.TimeZone == "" || rule.TimeZone == "Local" || len(rule.TimeZone) > 128 {
		return automationCalendar{}, errors.New("请选择有效的时区")
	}
	location, err := automationLocation(rule.TimeZone)
	if err != nil {
		return automationCalendar{}, errors.New("时区无效")
	}
	calendar := automationCalendar{rule: rule, location: location}
	invalid := errors.New("触发规则无效")
	switch rule.Kind {
	case "paper-import":
		if rule.At != "" || rule.Time != "" || len(rule.Weekdays) != 0 || rule.DayOfMonth != 0 {
			return calendar, invalid
		}
		return calendar, nil
	case "once":
		if rule.Time != "" || len(rule.Weekdays) != 0 || rule.DayOfMonth != 0 {
			return calendar, invalid
		}
		civil, err := time.Parse(automationMinuteLayout, rule.At)
		if err != nil || civil.Year() < 1 || civil.Format(automationMinuteLayout) != rule.At {
			return calendar, errors.New("请选择有效的执行时间")
		}
		calendar.clock = automationCivilInstant(civil, location)
		if calendar.clock.IsZero() {
			return calendar, errors.New("时区调整导致所选时间不存在，请选择其他时间")
		}
		return calendar, nil
	case "daily", "weekly", "monthly":
		if rule.At != "" || (rule.Kind != "weekly" && len(rule.Weekdays) != 0) || (rule.Kind != "monthly" && rule.DayOfMonth != 0) {
			return calendar, invalid
		}
	default:
		return calendar, invalid
	}
	calendar.clock, err = time.Parse(automationTimeLayout, rule.Time)
	if err != nil || calendar.clock.Format(automationTimeLayout) != rule.Time {
		return calendar, errors.New("请选择有效的执行时刻")
	}
	if rule.Kind == "weekly" {
		var seen [8]bool
		if len(rule.Weekdays) == 0 || len(rule.Weekdays) > 7 {
			return calendar, errors.New("请选择执行日")
		}
		for _, day := range rule.Weekdays {
			if day < 1 || day > 7 || seen[day] {
				return calendar, errors.New("星期设置无效")
			}
			seen[day] = true
		}
	}
	if rule.Kind == "monthly" && (rule.DayOfMonth < 1 || rule.DayOfMonth > 31) {
		return calendar, errors.New("请选择有效的月执行日")
	}
	return calendar, nil
}

// Treat civil time as UTC arithmetic until an exact offset match is found.
// A gap has no match; a fold uses only the first instant of that civil minute.
func automationCivilInstant(civil time.Time, location *time.Location) time.Time {
	var first time.Time
	end := civil.Add(26 * time.Hour)
	for probe := civil.Add(-26 * time.Hour); !probe.After(end); {
		local := probe.In(location)
		_, offset := local.Zone()
		candidate := civil.Add(-time.Duration(offset) * time.Second)
		_, actual := candidate.In(location).Zone()
		if offset == actual && (first.IsZero() || candidate.Before(first)) {
			first = candidate
		}
		_, next := local.ZoneBounds()
		if !next.After(probe) {
			break
		}
		probe = next
	}
	return first
}

// next is strictly future. It starts from the current civil date, not a missed
// occurrence, so prolonged shutdown/suspension does not produce a backlog.
func (c automationCalendar) next(after time.Time) time.Time {
	switch c.rule.Kind {
	case "paper-import":
		return time.Time{}
	case "once":
		if c.clock.After(after) {
			return c.clock
		}
		return time.Time{}
	}
	y, m, d := after.In(c.location).Date()
	for date := time.Date(y, m, d, c.clock.Hour(), c.clock.Minute(), 0, 0, time.UTC); ; date = date.AddDate(0, 0, 1) {
		switch c.rule.Kind {
		case "weekly":
			if !slices.Contains(c.rule.Weekdays, (int(date.Weekday())+6)%7+1) {
				continue
			}
		case "monthly":
			last := time.Date(date.Year(), date.Month()+1, 0, 0, 0, 0, 0, time.UTC).Day()
			if date.Day() != min(last, c.rule.DayOfMonth) {
				continue
			}
		}
		if instant := automationCivilInstant(date, c.location); !instant.IsZero() && instant.After(after) {
			return instant
		}
	}
}
