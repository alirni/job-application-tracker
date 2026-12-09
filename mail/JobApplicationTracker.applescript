use framework "Foundation"
use scripting additions

property trackerAddress : "__TRACKER_ACCOUNT__"
property trackerInbox : "__TRACKER_INBOX__"
property trackerStart : "__TRACKER_START__"
property hiringSubject : "__HIRING_SUBJECT__"
property roleApplicationSubject : "__ROLE_APPLICATION_SUBJECT__"
property hiringSender : "__HIRING_SENDER__"
property atsSender : "__ATS_SENDER__"
property recruitmentSubject : "__RECRUITMENT_SUBJECT__"
property unrelatedSubject : "__UNRELATED_SUBJECT__"

using terms from application "Mail"
	on perform mail action with messages matchingMessages for rule theRule
		my reportRuleStatus("callback entered")
		my processRuleMessages(matchingMessages)
	end perform mail action with messages

	on processRuleMessages(messageList)
		repeat with messageIndex from 1 to count of messageList
			try
				set selectedMessage to item messageIndex of messageList
				my processRuleMessage(selectedMessage, true)
			on error errorText number errorCode
				my reportRuleStatus("error " & errorCode & " unpacking callback")
			end try
		end repeat
	end processRuleMessages

	on processRuleMessage(selectedMessage, recoverReference)
		set stageName to "reading subject"
		try
				try
					tell application "Mail" to set mailSubjectValue to get subject of selectedMessage
				on error lookupText number lookupCode
					if lookupCode is not -1728 or not recoverReference then error lookupText number lookupCode
					set stageName to "resolving message in configured Inbox"
					set localIdentifier to my messageIdFromLookupError(lookupText)
					try
						if localIdentifier is missing value then error "Mail did not provide a stable message identifier" number -1728
						set selectedMessage to my waitForInboxMessage(localIdentifier)
						tell application "Mail" to set mailSubjectValue to get subject of selectedMessage
					on error inboxError number inboxCode
						if inboxCode is not -1728 then error inboxError number inboxCode
						set stageName to "recovering recently received Inbox messages"
						my recoverRecentInbox()
						return
					end try
				end try
				set stageName to "converting subject"
				set mailSubject to mailSubjectValue as text
				set isProbe to mailSubject contains "JAT SETUP CHECK "
				if isProbe then my reportRuleStatus("test callback")
				set stageName to "account and received date"
				tell application "Mail"
					set addresses to email addresses of account of mailbox of selectedMessage
					set receivedDate to date received of selectedMessage
				end tell
				if my isTrackerAccount(addresses) then
					set formatter to current application's NSISO8601DateFormatter's alloc()'s init()
					if my receivedAfterStart(formatter, receivedDate) then
						set stageName to "sender screening"
						tell application "Mail"
							set mailSender to (sender of selectedMessage) as text
						end tell
						if my eligibleMessage(mailSubject, mailSender) then
							set stageName to "message content"
							tell application "Mail"
								set mailID to (message id of selectedMessage) as text
								set mailHeaders to (all headers of selectedMessage) as text
								set mailText to (content of selectedMessage) as text
							end tell
							set receivedISO to (formatter's stringFromDate:receivedDate) as text
							set stageName to "local queue write"
							my enqueueMessage(mailID, receivedISO, mailSubject, mailSender, mailHeaders, mailText)
						if isProbe then
							my reportRuleStatus("test queued")
						else
							my reportRuleStatus("hiring message queued")
						end if
						else if isProbe then
							my reportRuleStatus("test excluded by sender and subject filter")
						end if
					else if isProbe then
						my reportRuleStatus("test predates setup")
					end if
				else if isProbe then
					my reportRuleStatus("test account mismatch")
				end if
			on error errorText number errorCode
				set hasList to (errorText contains "of {")
				set hasIdentifier to (errorText contains "message id" or errorText contains "«class mssg» id")
				my reportRuleStatus("error " & errorCode & " during " & stageName & "; list=" & hasList & "; identifies message by id=" & hasIdentifier)
		end try
	end processRuleMessage

	on waitForInboxMessage(localIdentifier)
		-- On new delivery, Mail may dispatch the rule before its Inbox index can resolve the message.
		repeat with attemptNumber from 1 to 5
			try
				set candidateMessage to my inboxMessageWithId(localIdentifier)
				-- Mail can return the specifier before it can resolve the underlying message.
				tell application "Mail" to get subject of candidateMessage
				return candidateMessage
			on error failureText number failureCode
				if failureCode is not -1728 or attemptNumber is 5 then error failureText number failureCode
				delay (attemptNumber * 2)
			end try
		end repeat
	end waitForInboxMessage

	on inboxMessageWithId(localIdentifier)
		set queueMailbox to my configuredInbox()
		tell application "Mail" to return first message of queueMailbox whose id is localIdentifier
	end inboxMessageWithId

	on recoverRecentInbox()
		-- Mail can route a newly synced item under a provisional ID. Only examine fresh arrivals
		-- in the approved account, and still apply the filter and original setup cutoff.
		set stageDate to (current date) - 90
		my reportRuleStatus("starting fresh Inbox recovery")
		set queueMailbox to my configuredInbox()
		repeat with attemptNumber from 1 to 4
			with timeout of 15 seconds
				tell application "Mail" to set recentMessages to every message of queueMailbox whose date received is greater than or equal to stageDate
			end timeout
			set recentCount to count of recentMessages
			if recentCount is greater than 0 then exit repeat
			if attemptNumber is less than 4 then delay 5
		end repeat
		if recentCount is greater than 30 then
			my reportRuleStatus("recent Inbox count exceeded safety limit")
			return
		end if
		my reportRuleStatus("fresh Inbox recovery found " & recentCount & " candidates")
		repeat with recentIndex from 1 to recentCount
			my processRuleMessage(item recentIndex of recentMessages, false)
		end repeat
	end recoverRecentInbox

	on configuredInbox()
		tell application "Mail" to set configuredAccounts to accounts
		repeat with accountIndex from 1 to count of configuredAccounts
			set possibleAccount to item accountIndex of configuredAccounts
			tell application "Mail" to set configuredAddresses to email addresses of possibleAccount
			if my isTrackerAccount(configuredAddresses) then
				tell application "Mail" to return mailbox "INBOX" of possibleAccount
			end if
		end repeat
		error "Configured Mail account was not found" number -1728
	end configuredInbox
end using terms from

on messageIdFromLookupError(lookupText)
	set errorValue to current application's NSString's stringWithString:lookupText
	set idPattern to "(?i)(?:message|«class mssg») id ([0-9]+)"
	set expression to current application's NSRegularExpression's regularExpressionWithPattern:idPattern options:0 |error|:(missing value)
	set hit to expression's firstMatchInString:errorValue options:0 range:{location:0, |length|:(errorValue's |length|())}
	if hit is missing value then return missing value
	set idValue to (errorValue's substringWithRange:(hit's rangeAtIndex:1)) as text
	return idValue as integer
end messageIdFromLookupError

on receivedAfterStart(formatter, receivedDate)
	set startDate to formatter's dateFromString:trackerStart
	if startDate is missing value or receivedDate is missing value then return false
	return (((startDate's compare:receivedDate) as integer) is not 1)
end receivedAfterStart

on reportRuleStatus(statusText)
	-- Record stage names and numeric failures only, without message metadata or contents.
	try
		set statusValue to current application's NSString's stringWithString:statusText
		(statusValue's writeToFile:(trackerInbox & "/../rule-status.txt") atomically:true encoding:(current application's NSUTF8StringEncoding) |error|:(missing value))
	end try
	(current application's NSLog("Job Application Tracker Mail rule: " & statusText))
end reportRuleStatus

on isTrackerAccount(addresses)
	ignoring case
		repeat with addressValue in addresses
			if (addressValue as text) is trackerAddress then return true
		end repeat
	end ignoring
	return false
end isTrackerAccount

on containsPattern(value, pattern)
	set valueText to current application's NSString's stringWithString:value
	set matchRange to valueText's rangeOfString:("(?i)" & pattern) options:(current application's NSRegularExpressionSearch)
	return (|length| of matchRange) > 0
end containsPattern

on eligibleMessage(mailSubject, mailSender)
	if my containsPattern(mailSubject, unrelatedSubject) then return false
	if my containsPattern(mailSubject, hiringSubject) then return true
	if my containsPattern(mailSubject, roleApplicationSubject) then return true
	if not (my containsPattern(mailSubject, recruitmentSubject)) then return false
	return (my containsPattern(mailSender, atsSender)) or (my containsPattern(mailSender, hiringSender))
end eligibleMessage

on threadHeaders(value)
	set headerText to current application's NSString's stringWithString:value
	set headerLength to headerText's |length|()
	set threadPattern to "(?im)^(?:In-Reply-To|References):[^\\r\\n]*(?:\\r?\\n[ \\t]+[^\\r\\n]*)*"
	set expression to current application's NSRegularExpression's regularExpressionWithPattern:threadPattern options:0 |error|:(missing value)
	set matches to expression's matchesInString:headerText options:0 range:{location:0, |length|:headerLength}
	set kept to current application's NSMutableArray's array()
	repeat with headerMatch in matches
		(kept's addObject:(headerText's substringWithRange:(headerMatch's range())))
	end repeat
	return (kept's componentsJoinedByString:linefeed) as text
end threadHeaders

on capText(value, limit)
	if (length of value) is greater than limit then return text 1 thru limit of value
	return value
end capText

on enqueueMessage(mailID, receivedISO, mailSubject, mailSender, mailHeaders, mailText)
	set bodyValue to my capText(mailText, 24000)
	set headersValue to my threadHeaders(my capText(mailHeaders, 32000))
	set payload to {messageId:mailID, receivedAt:receivedISO, subject:mailSubject, sender:mailSender, headers:headersValue, body:bodyValue}
	set encoded to current application's NSJSONSerialization's dataWithJSONObject:payload options:0 |error|:(missing value)
	if encoded is missing value then error "Cannot encode message"
	set identifier to (current application's NSUUID's UUID()'s UUIDString()) as text
	set diskPath to trackerInbox & "/" & identifier & ".json"
	set didWrite to encoded's writeToFile:diskPath atomically:true
	if not (didWrite as boolean) then error "Cannot write local mail queue"
end enqueueMessage
