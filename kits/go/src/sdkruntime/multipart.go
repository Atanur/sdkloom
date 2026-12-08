// sdkloom Go kit: multipart/form-data request bodies.
package sdkruntime

import (
	"bytes"
	"strings"
)

// @block       http.multipart
// @summary     A multipart/form-data body (RFC 7578) built from text fields and files, immutable; encoded with a random boundary, one part per field with a Content-Disposition naming it (and the file name for files), quotes and line breaks in names percent-encoded.
// @versions    >=1.18
// @source      [1] https://www.rfc-editor.org/rfc/rfc7578#section-4.2
// @quote       [1] "Each part MUST contain a Content-Disposition header field"
// @source      [2] https://www.rfc-editor.org/rfc/rfc7578#section-4.1
// @quote       [2] "As with other multipart types, the parts are delimited with a boundary delimiter"
// @retrieved   2026-12-06
// @tests       tests/multipart_test.go
// @requirement SDKL-HTTP-005
// @requirement SDKL-HTTP-013

// MultipartPart is a text field, or a file when Filename is set.
type MultipartPart struct {
	Name        string
	Value       []byte
	Filename    string
	ContentType string
}

// MultipartForm holds text fields and files in order: MultipartForm{}.Field("title", "Q4").File("report", "q4.pdf", "application/pdf", data).
type MultipartForm struct {
	Parts []MultipartPart
}

// Field returns a copy with a text field added.
func (f MultipartForm) Field(name, value string) MultipartForm {
	return f.with(MultipartPart{Name: name, Value: []byte(value)})
}

// File returns a copy with a file added.
func (f MultipartForm) File(name, filename, contentType string, data []byte) MultipartForm {
	return f.with(MultipartPart{Name: name, Value: append([]byte(nil), data...), Filename: filename, ContentType: contentType})
}

func (f MultipartForm) with(part MultipartPart) MultipartForm {
	parts := append(append([]MultipartPart(nil), f.Parts...), part)
	return MultipartForm{Parts: parts}
}

// PartSpec is one named part of a typed multipart body: a text field or a file, required unless Optional.
// ContentType is what a file is sent with when the form gives none.
type PartSpec struct {
	Name        string
	File        bool
	Optional    bool
	ContentType string
}

// CheckParts checks a form against the parts its operation names: every part must be named, a required one present,
// a text field without a file name and a file with one; each problem is an ArgumentError. It returns the form with the
// declared content type on files that have none.
func CheckParts(form MultipartForm, specs []PartSpec) (MultipartForm, error) {
	known := map[string]PartSpec{}
	names := make([]string, len(specs))
	for i, spec := range specs {
		known[spec.Name] = spec
		names[i] = spec.Name
	}
	present := map[string]bool{}
	checked := make([]MultipartPart, len(form.Parts))
	for i, part := range form.Parts {
		spec, ok := known[part.Name]
		switch {
		case !ok:
			return form, &ArgumentError{Message: "multipart part " + part.Name + " is not one of " + strings.Join(names, ", ")}
		case spec.File && part.Filename == "":
			return form, &ArgumentError{Message: "multipart part " + part.Name + " must be a file"}
		case !spec.File && part.Filename != "":
			return form, &ArgumentError{Message: "multipart part " + part.Name + " is a text field, not a file"}
		}
		present[part.Name] = true
		if part.Filename != "" && part.ContentType == "" {
			part.ContentType = spec.ContentType
		}
		checked[i] = part
	}
	for _, spec := range specs {
		if !spec.Optional && !present[spec.Name] {
			return form, &ArgumentError{Message: "multipart part " + spec.Name + " is required"}
		}
	}
	return MultipartForm{Parts: checked}, nil
}

var formQuoting = strings.NewReplacer(`"`, "%22", "\r", "%0D", "\n", "%0A")

// Encode returns the body for this boundary.
func (f MultipartForm) Encode(boundary string) []byte {
	var out bytes.Buffer
	for _, part := range f.Parts {
		out.WriteString("--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + formQuoting.Replace(part.Name) + "\"")
		if part.Filename != "" {
			contentType := part.ContentType
			if contentType == "" {
				contentType = "application/octet-stream"
			}
			out.WriteString("; filename=\"" + formQuoting.Replace(part.Filename) + "\"\r\nContent-Type: " + contentType)
		}
		out.WriteString("\r\n\r\n")
		out.Write(part.Value)
		out.WriteString("\r\n")
	}
	out.WriteString("--" + boundary + "--\r\n")
	return out.Bytes()
}

// MultipartBoundary returns a random boundary.
func MultipartBoundary() string {
	return "sdkloom-" + RandomUUID()
}

// @end
